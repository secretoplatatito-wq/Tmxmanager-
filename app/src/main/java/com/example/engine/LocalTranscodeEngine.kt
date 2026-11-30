package com.example.engine

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import com.example.model.CodecCapabilityInfo
import com.example.model.DeviceHardwareProfile
import com.example.model.ExecutionMode
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.ResolutionTarget
import com.example.model.TranscodeConfig
import com.example.model.TranscodeJobState
import com.example.model.TranscodeReport
import com.example.model.VideoCodecType
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.nio.ByteBuffer
import kotlin.coroutines.coroutineContext
import kotlin.math.min
import kotlin.math.roundToInt

class LocalTranscodeEngine(
    private val context: Context,
    private val capabilityDetector: DeviceCapabilityDetector
) {

    private data class EncoderAttempt(
        val encoderInfo: CodecCapabilityInfo,
        val mimeType: String,
        val width: Int,
        val height: Int,
        val fps: Int,
        val bitrateBps: Long,
        val forceHdr10Profile: Boolean,
        val hdrMode: HdrMode,
        val fallbackNote: String? = null
    )

    suspend fun transcode(
        source: MediaInspectionResult,
        config: TranscodeConfig,
        hardwareProfile: DeviceHardwareProfile,
        executionMode: ExecutionMode,
        thermalGuardEnabled: Boolean,
        preferRemuxCopy: Boolean = false,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport = withContext(Dispatchers.Default) {
        val validation = capabilityDetector.validateConfig(config, hardwareProfile, executionMode)
        require(validation.isValid) {
            validation.errors.joinToString("\n")
        }

        val outDir = File(context.filesDir, "tmx_outputs").apply { mkdirs() }
        val baseName = source.displayName.substringBeforeLast('.').replace(Regex("[^A-Za-z0-9._-]"), "_")
        val ext = if (config.container.muxerNativeSupported) config.container.extension else "mp4"
        val outFile = File(outDir, "TMX_${baseName}_${System.currentTimeMillis()}.$ext")

        val baseNotes = mutableListOf<String>()
        baseNotes.addAll(validation.warnings)
        if (!config.container.muxerNativeSupported) {
            baseNotes += "Container switched to MP4 for native MediaMuxer compatibility; use FFmpeg CLI in Services for ${config.container.label}."
        }

        val startTimeMs = System.currentTimeMillis()
        if (preferRemuxCopy && source.kind == MediaInputKind.VIDEO) {
            val planned = CompatibilityAndHdrAnalyzer.buildPlannedChangeSummary(
                source = source,
                config = config,
                hardware = hardwareProfile,
                preferStreamCopyIfCompatible = true
            )
            if (planned.isLosslessVideo) {
                return@withContext remuxStreamCopy(
                    source = source,
                    outFile = outFile,
                    config = config,
                    notes = baseNotes,
                    startTimeMs = startTimeMs,
                    onProgress = onProgress
                )
            }
        }

        val (targetW, targetH) = resolveDimensions(source, config)
        val targetFps = validation.effectiveFps
        var targetBitrateBps = validation.effectiveBitrateBps

        if (thermalGuardEnabled && hardwareProfile.thermalStatusCode >= 3) {
            targetBitrateBps = (targetBitrateBps * 0.6).toLong().coerceAtLeast(4_000_000L)
            baseNotes += "Thermal guard reduced bitrate due to ${hardwareProfile.thermalStatusLabel} device temperature."
        }

        val attempts = buildAttemptPlans(
            config = config,
            profile = hardwareProfile,
            executionMode = executionMode,
            targetW = targetW,
            targetH = targetH,
            targetFps = targetFps,
            targetBitrateBps = targetBitrateBps
        )
        require(attempts.isNotEmpty()) {
            "No compatible encoder available for ${config.codec.displayName}."
        }

        var lastError: Throwable? = null

        for ((index, attempt) in attempts.withIndex()) {
            coroutineContext.ensureActive()
            if (outFile.exists()) outFile.delete()

            val attemptNotes = baseNotes.toMutableList()
            attempt.fallbackNote?.let { attemptNotes += it }

            try {
                return@withContext if (source.kind == MediaInputKind.IMAGE) {
                    encodeImageToVideo(
                        sourceUri = source.uri,
                        outFile = outFile,
                        attempt = attempt,
                        durationSec = config.imageDurationSeconds.coerceIn(1, 60),
                        config = config,
                        notes = attemptNotes,
                        startTimeMs = startTimeMs,
                        onProgress = onProgress
                    )
                } else {
                    encodeVideoToVideo(
                        source = source,
                        outFile = outFile,
                        attempt = attempt,
                        config = config,
                        notes = attemptNotes,
                        startTimeMs = startTimeMs,
                        onProgress = onProgress
                    )
                }
            } catch (ce: CancellationException) {
                outFile.delete()
                throw ce
            } catch (t: Throwable) {
                outFile.delete()
                lastError = t
                val hasNext = index < attempts.lastIndex
                if (!hasNext) throw t
            }
        }

        throw (lastError ?: IllegalStateException("Local transcode failed without an output file."))
    }

    private fun buildAttemptPlans(
        config: TranscodeConfig,
        profile: DeviceHardwareProfile,
        executionMode: ExecutionMode,
        targetW: Int,
        targetH: Int,
        targetFps: Int,
        targetBitrateBps: Long
    ): List<EncoderAttempt> {
        val allCodecs = MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
        val plans = mutableListOf<EncoderAttempt>()

        val primaryEncoder = selectEncoder(config.codec, profile, executionMode)
        if (primaryEncoder != null) {
            val (w1, h1, fps1, br1) = clampParamsToCodec(
                allCodecs, primaryEncoder.name, config.codec.mimeType, targetW, targetH, targetFps, targetBitrateBps
            )
            val wantsHdr10Profile = (config.hdrMode == HdrMode.HDR10 || config.hdrMode == HdrMode.DOLBY_VISION_COMPAT) &&
                primaryEncoder.supports10BitHdr &&
                config.codec == VideoCodecType.HEVC

            plans += EncoderAttempt(
                encoderInfo = primaryEncoder,
                mimeType = config.codec.mimeType,
                width = w1,
                height = h1,
                fps = fps1,
                bitrateBps = br1,
                forceHdr10Profile = wantsHdr10Profile,
                hdrMode = config.hdrMode
            )

            // Tier 2: Same encoder without forcing 10-bit HDR profile (8-bit surface compatibility + metadata)
            if (wantsHdr10Profile || fps1 > 60 || br1 > 50_000_000L) {
                plans += EncoderAttempt(
                    encoderInfo = primaryEncoder,
                    mimeType = config.codec.mimeType,
                    width = w1,
                    height = h1,
                    fps = fps1.coerceAtMost(60),
                    bitrateBps = br1.coerceAtMost(50_000_000L),
                    forceHdr10Profile = false,
                    hdrMode = config.hdrMode,
                    fallbackNote = "Encoder rejected high-profile HDR/120fps surface constraints; adapted to surface-compatible ${fps1.coerceAtMost(60)} FPS / ${(br1.coerceAtMost(50_000_000L) / 1e6).toInt()} Mbps."
                )
            }
        }

        // Tier 3: Software encoder matching requested codec (or H.264 baseline fallback)
        val swSameCodec = profile.codecs.firstOrNull {
            it.isEncoder && it.mimeType == config.codec.mimeType && !it.isHardwareAccelerated
        }
        if (swSameCodec != null && swSameCodec.name != primaryEncoder?.name) {
            val (wSw, hSw, fpsSw, brSw) = clampParamsToCodec(
                allCodecs, swSameCodec.name, swSameCodec.mimeType, targetW, targetH, targetFps.coerceAtMost(60), targetBitrateBps.coerceAtMost(40_000_000L)
            )
            plans += EncoderAttempt(
                encoderInfo = swSameCodec,
                mimeType = swSameCodec.mimeType,
                width = wSw,
                height = hSw,
                fps = fpsSw,
                bitrateBps = brSw,
                forceHdr10Profile = false,
                hdrMode = config.hdrMode,
                fallbackNote = "Switched to software encoder (${swSameCodec.name}) after hardware encoder rejected stream configuration."
            )
        }

        val swAvc = profile.codecs.firstOrNull {
            it.isEncoder && it.mimeType == MediaFormat.MIMETYPE_VIDEO_AVC && !it.isHardwareAccelerated
        } ?: profile.codecs.firstOrNull {
            it.isEncoder && it.mimeType == MediaFormat.MIMETYPE_VIDEO_AVC
        }
        if (swAvc != null && plans.none { it.encoderInfo.name == swAvc.name && !it.forceHdr10Profile }) {
            val (wAvc, hAvc, fpsAvc, brAvc) = clampParamsToCodec(
                allCodecs, swAvc.name, MediaFormat.MIMETYPE_VIDEO_AVC, targetW, targetH, targetFps.coerceAtMost(60), targetBitrateBps.coerceAtMost(35_000_000L)
            )
            plans += EncoderAttempt(
                encoderInfo = swAvc,
                mimeType = MediaFormat.MIMETYPE_VIDEO_AVC,
                width = wAvc,
                height = hAvc,
                fps = fpsAvc,
                bitrateBps = brAvc,
                forceHdr10Profile = false,
                hdrMode = HdrMode.SDR,
                fallbackNote = "Fallback to H.264/AVC (${swAvc.name}) at ${wAvc}x${hAvc} @ $fpsAvc FPS for universal compatibility."
            )
        }

        return plans
    }

    private data class ClampedParams(
        val width: Int,
        val height: Int,
        val fps: Int,
        val bitrateBps: Long
    )

    private fun clampParamsToCodec(
        allCodecs: Array<MediaCodecInfo>,
        codecName: String,
        mimeType: String,
        reqWidth: Int,
        reqHeight: Int,
        reqFps: Int,
        reqBitrateBps: Long
    ): ClampedParams {
        val info = allCodecs.firstOrNull { it.name == codecName } ?: return ClampedParams(reqWidth, reqHeight, reqFps, reqBitrateBps)
        val caps = runCatching { info.getCapabilitiesForType(mimeType) }.getOrNull() ?: return ClampedParams(reqWidth, reqHeight, reqFps, reqBitrateBps)
        val vCaps = caps.videoCapabilities ?: return ClampedParams(reqWidth, reqHeight, reqFps, reqBitrateBps)

        var w = reqWidth
        var h = reqHeight

        if (!vCaps.isSizeSupported(w, h)) {
            val maxW = vCaps.supportedWidths.upper
            val maxH = vCaps.supportedHeights.upper
            val scale = min(
                maxW.toDouble() / w.toDouble(),
                maxH.toDouble() / h.toDouble()
            ).coerceAtMost(1.0)
            val wAlign = vCaps.widthAlignment.coerceAtLeast(2)
            val hAlign = vCaps.heightAlignment.coerceAtLeast(2)
            w = (((w * scale).roundToInt()) / wAlign).coerceAtLeast(1) * wAlign
            h = (((h * scale).roundToInt()) / hAlign).coerceAtLeast(1) * hAlign
        }

        val maxSupportedFps = runCatching {
            vCaps.getSupportedFrameRatesFor(w, h)?.upper?.toInt()
        }.getOrNull() ?: vCaps.supportedFrameRates.upper.toInt()
        val fps = reqFps.coerceIn(1, maxSupportedFps.coerceAtLeast(1))

        val maxBr = vCaps.bitrateRange.upper.toLong()
        val minBr = vCaps.bitrateRange.lower.toLong()
        val br = reqBitrateBps.coerceIn(minBr.coerceAtLeast(250_000L), maxBr.coerceAtLeast(250_000L))

        return ClampedParams(w, h, fps, br)
    }

    private suspend fun encodeImageToVideo(
        sourceUri: Uri,
        outFile: File,
        attempt: EncoderAttempt,
        durationSec: Int,
        config: TranscodeConfig,
        notes: MutableList<String>,
        startTimeMs: Long,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport {
        val width = attempt.width
        val height = attempt.height
        val fps = attempt.fps
        val encoderInfo = attempt.encoderInfo

        val rawBitmap = decodeBitmap(sourceUri)
        val scaledBitmap = Bitmap.createScaledBitmap(rawBitmap, width, height, true)
        if (scaledBitmap !== rawBitmap) rawBitmap.recycle()

        val format = createVideoFormat(attempt, config)
        var encoder: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var egl: EglTranscodeSurface? = null
        var encoderStarted = false
        var muxerStarted = false

        try {
            encoder = MediaCodec.createByCodecName(encoderInfo.name)
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val inputSurface = encoder.createInputSurface()
            encoder.start()
            encoderStarted = true

            egl = EglTranscodeSurface(inputSurface)
            egl.uploadBitmap(scaledBitmap)
            scaledBitmap.recycle()

            val muxerFormat = if (config.container.extension == "webm" && attempt.mimeType == MediaFormat.MIMETYPE_VIDEO_AV1) {
                MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM
            } else {
                MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4
            }
            muxer = MediaMuxer(outFile.absolutePath, muxerFormat)

            val totalFrames = (fps * durationSec).coerceAtLeast(1)
            val bufferInfo = MediaCodec.BufferInfo()
            var trackIndex = -1
            var encodedBytes = 0L

            for (frameIdx in 0 until totalFrames) {
                coroutineContext.ensureActive()

                val ptsNs = (frameIdx.toLong() * 1_000_000_000L) / fps
                val motionScale = if (config.imageMotionBoost) {
                    1.0f + (0.06f * (frameIdx.toFloat() / totalFrames.toFloat()))
                } else {
                    1.0f
                }
                val gain = when (attempt.hdrMode) {
                    HdrMode.HDR10, HdrMode.DOLBY_VISION_COMPAT -> config.superbrightGain
                    HdrMode.HLG -> 1.12f
                    HdrMode.SDR -> 1.0f
                }

                egl.renderBitmapFrame(width, height, gain, motionScale, ptsNs)

                val drained = drainEncoder(
                    encoder = encoder,
                    muxer = muxer,
                    bufferInfo = bufferInfo,
                    endOfStream = false,
                    currentTrackIndex = trackIndex,
                    muxerStarted = muxerStarted
                )
                trackIndex = drained.trackIndex
                muxerStarted = drained.muxerStarted
                encodedBytes += drained.bytesWritten

                if (frameIdx % 4 == 0 || frameIdx == totalFrames - 1) {
                    val elapsed = (System.currentTimeMillis() - startTimeMs).coerceAtLeast(1L)
                    val curFps = (frameIdx + 1) * 1000f / elapsed
                    val curMbps = (encodedBytes * 8.0) / (elapsed * 1000.0)
                    onProgress(
                        TranscodeJobState.Processing(
                            progress = (frameIdx + 1).toFloat() / totalFrames.toFloat(),
                            currentFrame = frameIdx + 1,
                            totalEstimatedFrames = totalFrames,
                            currentFps = curFps,
                            currentMbps = curMbps,
                            stageLabel = "GL Surface -> ${encoderInfo.name}",
                            thermalLabel = capabilityDetector.readThermalStatus().first,
                            elapsedMs = elapsed
                        )
                    )
                }
            }

            encoder.signalEndOfInputStream()
            val finalDrain = drainEncoder(
                encoder = encoder,
                muxer = muxer,
                bufferInfo = bufferInfo,
                endOfStream = true,
                currentTrackIndex = trackIndex,
                muxerStarted = muxerStarted
            )
            muxerStarted = finalDrain.muxerStarted

            if (!muxerStarted) {
                error("Encoder produced no output frames.")
            }

            return finalizeReport(
                outFile = outFile,
                width = width,
                height = height,
                fps = fps,
                config = config,
                attempt = attempt,
                durationMs = durationSec * 1000L,
                elapsedMs = System.currentTimeMillis() - startTimeMs,
                notes = notes
            )
        } finally {
            if (encoderStarted) runCatching { encoder?.stop() }
            runCatching { encoder?.release() }
            runCatching { egl?.release() }
            if (muxerStarted) runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
    }

    private suspend fun encodeVideoToVideo(
        source: MediaInspectionResult,
        outFile: File,
        attempt: EncoderAttempt,
        config: TranscodeConfig,
        notes: MutableList<String>,
        startTimeMs: Long,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport {
        val width = attempt.width
        val height = attempt.height
        val fps = attempt.fps
        val encoderInfo = attempt.encoderInfo

        val extractor = MediaExtractor()
        extractor.setDataSource(context, source.uri, null)

        var videoTrackIdx = -1
        var audioTrackIdx = -1
        var videoFormat: MediaFormat? = null
        var audioFormat: MediaFormat? = null

        for (i in 0 until extractor.trackCount) {
            val fmt = extractor.getTrackFormat(i)
            val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
            if (videoTrackIdx < 0 && mime.startsWith("video/")) {
                videoTrackIdx = i
                videoFormat = fmt
            } else if (audioTrackIdx < 0 && isMp4MuxableAudio(mime)) {
                audioTrackIdx = i
                audioFormat = fmt
            }
        }

        require(videoTrackIdx >= 0 && videoFormat != null) { "Source contains no decodable video track." }

        val encFormat = createVideoFormat(attempt, config)
        val decoderMime = videoFormat.getString(MediaFormat.KEY_MIME)!!

        var encoder: MediaCodec? = null
        var decoder: MediaCodec? = null
        var muxer: MediaMuxer? = null
        var egl: EglTranscodeSurface? = null
        var encoderStarted = false
        var decoderStarted = false
        var muxerStarted = false

        try {
            encoder = MediaCodec.createByCodecName(encoderInfo.name)
            encoder.configure(encFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val encInputSurface = encoder.createInputSurface()
            encoder.start()
            encoderStarted = true

            egl = EglTranscodeSurface(encInputSurface)
            val frameLock = Object()
            var frameAvailable = false
            val decSurface = egl.createDecoderInputSurface {
                synchronized(frameLock) {
                    frameAvailable = true
                    frameLock.notifyAll()
                }
            }

            decoder = MediaCodec.createDecoderByType(decoderMime)
            decoder.configure(videoFormat, decSurface, null, 0)
            decoder.start()
            decoderStarted = true

            muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            extractor.selectTrack(videoTrackIdx)
            val durationMs = source.durationMs ?: 5000L
            val estimatedFrames = ((durationMs / 1000.0) * fps).roundToInt().coerceAtLeast(1)

            val decInfo = MediaCodec.BufferInfo()
            val encInfo = MediaCodec.BufferInfo()
            var encVideoTrack = -1
            var encAudioTrack = -1
            var inputDone = false
            var decodeDone = false
            var frameCount = 0
            var bytesWritten = 0L

            val pendingAudioFormat = audioFormat
            val gain = if (attempt.hdrMode == HdrMode.HDR10 || attempt.hdrMode == HdrMode.DOLBY_VISION_COMPAT) {
                config.superbrightGain
            } else {
                1.0f
            }

            while (!decodeDone) {
                coroutineContext.ensureActive()

                if (!inputDone) {
                    val inIdx = decoder.dequeueInputBuffer(10_000L)
                    if (inIdx >= 0) {
                        val buf = decoder.getInputBuffer(inIdx)!!
                        val sampleSize = extractor.readSampleData(buf, 0)
                        if (sampleSize < 0) {
                            decoder.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            decoder.queueInputBuffer(inIdx, 0, sampleSize, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }

                val outIdx = decoder.dequeueOutputBuffer(decInfo, 10_000L)
                if (outIdx >= 0) {
                    val doRender = decInfo.size > 0
                    if (doRender) {
                        synchronized(frameLock) { frameAvailable = false }
                    }
                    decoder.releaseOutputBuffer(outIdx, doRender)

                    if (doRender) {
                        val timedOut = synchronized(frameLock) {
                            val deadline = System.currentTimeMillis() + 1000L
                            while (!frameAvailable && System.currentTimeMillis() < deadline) {
                                frameLock.wait(100L)
                            }
                            !frameAvailable
                        }
                        if (!timedOut) {
                            val ptsNs = decInfo.presentationTimeUs * 1000L
                            egl.renderOesFrame(width, height, gain, ptsNs)
                            frameCount++
                        }
                    }

                    if ((decInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        decodeDone = true
                        encoder.signalEndOfInputStream()
                    }
                }

                val drained = drainEncoderWithOptionalAudio(
                    encoder = encoder,
                    muxer = muxer,
                    bufferInfo = encInfo,
                    endOfStream = decodeDone,
                    currentVideoTrack = encVideoTrack,
                    currentAudioTrack = encAudioTrack,
                    pendingAudioFormat = pendingAudioFormat,
                    muxerStarted = muxerStarted
                )
                encVideoTrack = drained.videoTrackIndex
                encAudioTrack = drained.audioTrackIndex
                muxerStarted = drained.muxerStarted
                bytesWritten += drained.bytesWritten

                if (frameCount % 5 == 0 || decodeDone) {
                    val elapsed = (System.currentTimeMillis() - startTimeMs).coerceAtLeast(1L)
                    val progress = if (durationMs > 0) {
                        (decInfo.presentationTimeUs / (durationMs * 1000f)).coerceIn(0f, 0.96f)
                    } else {
                        (frameCount.toFloat() / estimatedFrames.toFloat()).coerceIn(0f, 0.96f)
                    }
                    onProgress(
                        TranscodeJobState.Processing(
                            progress = if (decodeDone) 0.97f else progress,
                            currentFrame = frameCount,
                            totalEstimatedFrames = estimatedFrames,
                            currentFps = (frameCount * 1000f) / elapsed,
                            currentMbps = (bytesWritten * 8.0) / (elapsed * 1000.0),
                            stageLabel = "Decode -> GL -> ${encoderInfo.name}",
                            thermalLabel = capabilityDetector.readThermalStatus().first,
                            elapsedMs = elapsed
                        )
                    )
                }
            }

            if (!muxerStarted) {
                error("Encoder produced no muxed frames.")
            }

            if (audioTrackIdx >= 0 && encAudioTrack >= 0) {
                extractor.unselectTrack(videoTrackIdx)
                extractor.selectTrack(audioTrackIdx)
                extractor.seekTo(0, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
                val audioBuf = ByteBuffer.allocate(512 * 1024)
                val audioInfo = MediaCodec.BufferInfo()
                while (true) {
                    coroutineContext.ensureActive()
                    val size = extractor.readSampleData(audioBuf, 0)
                    if (size < 0) break
                    audioInfo.offset = 0
                    audioInfo.size = size
                    audioInfo.presentationTimeUs = extractor.sampleTime
                    audioInfo.flags = mapExtractorFlagsToBufferFlags(extractor.sampleFlags)
                    muxer.writeSampleData(encAudioTrack, audioBuf, audioInfo)
                    extractor.advance()
                }
            } else if (audioTrackIdx >= 0 && encAudioTrack < 0) {
                notes += "Source audio track skipped during MP4 muxing; video master completed."
            }

            return finalizeReport(
                outFile = outFile,
                width = width,
                height = height,
                fps = fps,
                config = config,
                attempt = attempt,
                durationMs = durationMs,
                elapsedMs = System.currentTimeMillis() - startTimeMs,
                notes = notes
            )
        } finally {
            if (decoderStarted) runCatching { decoder?.stop() }
            runCatching { decoder?.release() }
            if (encoderStarted) runCatching { encoder?.stop() }
            runCatching { encoder?.release() }
            runCatching { egl?.release() }
            runCatching { extractor.release() }
            if (muxerStarted) runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
    }

    private suspend fun remuxStreamCopy(
        source: MediaInspectionResult,
        outFile: File,
        config: TranscodeConfig,
        notes: MutableList<String>,
        startTimeMs: Long,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport {
        val extractor = MediaExtractor()
        extractor.setDataSource(context, source.uri, null)
        var muxer: MediaMuxer? = null
        var muxerStarted = false

        try {
            muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
            val trackMap = mutableMapOf<Int, Int>()
            for (i in 0 until extractor.trackCount) {
                val fmt = extractor.getTrackFormat(i)
                val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("video/") || isMp4MuxableAudio(mime)) {
                    runCatching { muxer.addTrack(fmt) }.getOrNull()?.let { muxIdx ->
                        trackMap[i] = muxIdx
                        extractor.selectTrack(i)
                    }
                }
            }
            check(trackMap.isNotEmpty()) { "No MP4-compatible streams found for stream copy remux." }

            muxer.start()
            muxerStarted = true

            val buffer = ByteBuffer.allocate(1024 * 1024)
            val info = MediaCodec.BufferInfo()
            val durationMs = (source.durationMs ?: 1000L).coerceAtLeast(1L)
            var samples = 0
            var bytesWritten = 0L

            while (true) {
                coroutineContext.ensureActive()
                val trackIdx = extractor.sampleTrackIndex
                if (trackIdx < 0) break
                val size = extractor.readSampleData(buffer, 0)
                if (size < 0) break

                val dstTrack = trackMap[trackIdx]
                if (dstTrack != null) {
                    info.offset = 0
                    info.size = size
                    info.presentationTimeUs = extractor.sampleTime
                    info.flags = mapExtractorFlagsToBufferFlags(extractor.sampleFlags)
                    muxer.writeSampleData(dstTrack, buffer, info)
                    bytesWritten += size
                    samples++

                    if (samples % 25 == 0) {
                        val elapsed = (System.currentTimeMillis() - startTimeMs).coerceAtLeast(1L)
                        val progress = (info.presentationTimeUs / (durationMs * 1000f)).coerceIn(0f, 0.97f)
                        onProgress(
                            TranscodeJobState.Processing(
                                progress = progress,
                                currentFrame = samples,
                                totalEstimatedFrames = samples,
                                currentFps = (samples * 1000f) / elapsed,
                                currentMbps = (bytesWritten * 8.0) / (elapsed * 1000.0),
                                stageLabel = "Stream Copy Remux (Lossless)",
                                thermalLabel = capabilityDetector.readThermalStatus().first,
                                elapsedMs = elapsed
                            )
                        )
                    }
                }
                extractor.advance()
            }

            notes += "Stream Copy Remux: original video bitstream copied without recompression."
            val size = outFile.length()
            val shaResult = Sha256IntegrityEngine.hashFile(outFile)
            val containerInfo = parseHeadOfFile(outFile)
            return TranscodeReport(
                outputFilePath = outFile.absolutePath,
                outputDisplayName = outFile.name,
                outputSizeBytes = size,
                outputWidth = source.width,
                outputHeight = source.height,
                outputFps = source.fps?.toInt() ?: config.fps,
                requestedBitrateMbps = config.bitrateMbps,
                actualBitrateMbps = (size * 8.0) / (durationMs * 1000.0),
                encoderUsed = "Stream Copy (MediaMuxer)",
                hardwareAccelerated = true,
                hdrPreservedOrApplied = source.hdrFormat ?: "Source Preserved",
                durationMs = durationMs,
                elapsedMs = (System.currentTimeMillis() - startTimeMs).coerceAtLeast(1L),
                sha256Hex = shaResult.sha256Hex,
                notes = notes,
                isRemuxCopy = true,
                selectionReason = "Source already matches container/codec compatibility; skipped re-encoding.",
                outputContainerInfo = containerInfo
            )
        } finally {
            runCatching { extractor.release() }
            if (muxerStarted) runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
    }

    private fun isMp4MuxableAudio(mime: String): Boolean {
        return mime == MediaFormat.MIMETYPE_AUDIO_AAC ||
            mime == MediaFormat.MIMETYPE_AUDIO_AMR_NB ||
            mime == MediaFormat.MIMETYPE_AUDIO_AMR_WB
    }

    private data class DrainResult(
        val trackIndex: Int,
        val muxerStarted: Boolean,
        val bytesWritten: Long
    )

    private data class DualDrainResult(
        val videoTrackIndex: Int,
        val audioTrackIndex: Int,
        val muxerStarted: Boolean,
        val bytesWritten: Long
    )

    private fun drainEncoder(
        encoder: MediaCodec,
        muxer: MediaMuxer,
        bufferInfo: MediaCodec.BufferInfo,
        endOfStream: Boolean,
        currentTrackIndex: Int,
        muxerStarted: Boolean
    ): DrainResult {
        var trackIdx = currentTrackIndex
        var started = muxerStarted
        var bytes = 0L
        val timeoutUs = if (endOfStream) 10_000L else 0L
        var emptyLoops = 0

        while (true) {
            val outIdx = encoder.dequeueOutputBuffer(bufferInfo, timeoutUs)
            when {
                outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream || ++emptyLoops > 25) break
                }
                outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    if (!started) {
                        trackIdx = muxer.addTrack(encoder.outputFormat)
                        muxer.start()
                        started = true
                    }
                }
                outIdx >= 0 -> {
                    val encodedData = encoder.getOutputBuffer(outIdx)
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                        bufferInfo.size = 0
                    }
                    if (bufferInfo.size > 0 && started && encodedData != null) {
                        encodedData.position(bufferInfo.offset)
                        encodedData.limit(bufferInfo.offset + bufferInfo.size)
                        muxer.writeSampleData(trackIdx, encodedData, bufferInfo)
                        bytes += bufferInfo.size
                    }
                    encoder.releaseOutputBuffer(outIdx, false)
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
                }
            }
        }
        return DrainResult(trackIdx, started, bytes)
    }

    private fun drainEncoderWithOptionalAudio(
        encoder: MediaCodec,
        muxer: MediaMuxer,
        bufferInfo: MediaCodec.BufferInfo,
        endOfStream: Boolean,
        currentVideoTrack: Int,
        currentAudioTrack: Int,
        pendingAudioFormat: MediaFormat?,
        muxerStarted: Boolean
    ): DualDrainResult {
        var vTrack = currentVideoTrack
        var aTrack = currentAudioTrack
        var started = muxerStarted
        var bytes = 0L
        val timeoutUs = if (endOfStream) 10_000L else 0L
        var emptyLoops = 0

        while (true) {
            val outIdx = encoder.dequeueOutputBuffer(bufferInfo, timeoutUs)
            when {
                outIdx == MediaCodec.INFO_TRY_AGAIN_LATER -> {
                    if (!endOfStream || ++emptyLoops > 25) break
                }
                outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                    if (!started) {
                        vTrack = muxer.addTrack(encoder.outputFormat)
                        if (pendingAudioFormat != null) {
                            aTrack = runCatching { muxer.addTrack(pendingAudioFormat) }.getOrDefault(-1)
                        }
                        muxer.start()
                        started = true
                    }
                }
                outIdx >= 0 -> {
                    val encodedData = encoder.getOutputBuffer(outIdx)
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                        bufferInfo.size = 0
                    }
                    if (bufferInfo.size > 0 && started && encodedData != null) {
                        encodedData.position(bufferInfo.offset)
                        encodedData.limit(bufferInfo.offset + bufferInfo.size)
                        muxer.writeSampleData(vTrack, encodedData, bufferInfo)
                        bytes += bufferInfo.size
                    }
                    encoder.releaseOutputBuffer(outIdx, false)
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
                }
            }
        }
        return DualDrainResult(vTrack, aTrack, started, bytes)
    }

    private fun createVideoFormat(attempt: EncoderAttempt, config: TranscodeConfig): MediaFormat {
        return MediaFormat.createVideoFormat(attempt.mimeType, attempt.width, attempt.height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, attempt.bitrateBps.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
            setInteger(MediaFormat.KEY_FRAME_RATE, attempt.fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)

            when (attempt.hdrMode) {
                HdrMode.HDR10, HdrMode.DOLBY_VISION_COMPAT -> {
                    setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT2020)
                    setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_ST2084)
                    setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
                    if (attempt.forceHdr10Profile && attempt.mimeType == MediaFormat.MIMETYPE_VIDEO_HEVC) {
                        val caps = runCatching {
                            MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
                                .firstOrNull { it.name == attempt.encoderInfo.name }
                                ?.getCapabilitiesForType(attempt.mimeType)
                        }.getOrNull()
                        val hasHdr10Profile = caps?.profileLevels?.any {
                            it.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10
                        } == true
                        if (hasHdr10Profile) {
                            setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10)
                        }
                    }
                }
                HdrMode.HLG -> {
                    setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT2020)
                    setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_HLG)
                    setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
                }
                HdrMode.SDR -> {
                    setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT709)
                    setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_SDR_VIDEO)
                }
            }
        }
    }

    private fun resolveDimensions(source: MediaInspectionResult, config: TranscodeConfig): Pair<Int, Int> {
        val rawW: Int
        val rawH: Int
        when (config.resolutionTarget) {
            ResolutionTarget.SOURCE -> {
                rawW = if (source.width > 0) source.width else 1920
                rawH = if (source.height > 0) source.height else 1080
            }
            ResolutionTarget.CUSTOM -> {
                rawW = config.customWidth
                rawH = config.customHeight
            }
            else -> {
                rawW = config.resolutionTarget.width ?: 1920
                rawH = config.resolutionTarget.height ?: 1080
            }
        }
        val alignedW = (rawW / 16).coerceAtLeast(8) * 16
        val alignedH = (rawH / 16).coerceAtLeast(8) * 16
        return alignedW to alignedH
    }

    private fun selectEncoder(
        codec: VideoCodecType,
        profile: DeviceHardwareProfile,
        mode: ExecutionMode
    ): CodecCapabilityInfo? {
        val candidates = profile.codecs.filter { it.isEncoder && it.mimeType == codec.mimeType }
        if (candidates.isEmpty()) return null
        return when (mode) {
            ExecutionMode.HARDWARE -> candidates.firstOrNull { it.isHardwareAccelerated } ?: candidates.first()
            ExecutionMode.SOFTWARE -> candidates.firstOrNull { !it.isHardwareAccelerated } ?: candidates.first()
            else -> candidates.sortedByDescending { it.isHardwareAccelerated }.first()
        }
    }

    private fun decodeBitmap(uri: Uri): Bitmap {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val src = ImageDecoder.createSource(context.contentResolver, uri)
            ImageDecoder.decodeBitmap(src) { decoder, _, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.isMutableRequired = true
            }
        } else {
            context.contentResolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream)
            } ?: error("Unable to decode selected image.")
        }
    }

    private suspend fun finalizeReport(
        outFile: File,
        width: Int,
        height: Int,
        fps: Int,
        config: TranscodeConfig,
        attempt: EncoderAttempt,
        durationMs: Long,
        elapsedMs: Long,
        notes: List<String>
    ): TranscodeReport {
        val size = outFile.length()
        val shaResult = Sha256IntegrityEngine.hashFile(outFile)
        val actualMbps = if (durationMs > 0) (size * 8.0) / (durationMs * 1000.0) else (attempt.bitrateBps / 1_000_000.0)
        val containerInfo = parseHeadOfFile(outFile)

        val retriever = MediaMetadataRetriever()
        val verifiedDuration = runCatching {
            retriever.setDataSource(outFile.absolutePath)
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: durationMs
        }.getOrDefault(durationMs).also {
            runCatching { retriever.release() }
        }

        val hdrNote = when {
            attempt.hdrMode == HdrMode.HDR10 && attempt.forceHdr10Profile -> "HDR10 (BT.2020 PQ 10-bit)"
            attempt.hdrMode == HdrMode.DOLBY_VISION_COMPAT -> "Dolby Vision Compat / ${if (attempt.forceHdr10Profile) "10-bit HDR10 Base" else "BT.2020 Metadata"}"
            attempt.hdrMode == HdrMode.HDR10 -> "HDR10 Metadata (BT.2020 PQ Compat)"
            attempt.hdrMode == HdrMode.HLG -> "HLG (BT.2020)"
            else -> "SDR (BT.709)"
        }

        return TranscodeReport(
            outputFilePath = outFile.absolutePath,
            outputDisplayName = outFile.name,
            outputSizeBytes = size,
            outputWidth = width,
            outputHeight = height,
            outputFps = fps,
            requestedBitrateMbps = config.bitrateMbps,
            actualBitrateMbps = actualMbps,
            encoderUsed = attempt.encoderInfo.name,
            hardwareAccelerated = attempt.encoderInfo.isHardwareAccelerated,
            hdrPreservedOrApplied = hdrNote,
            durationMs = verifiedDuration,
            elapsedMs = elapsedMs,
            sha256Hex = shaResult.sha256Hex,
            notes = notes,
            isRemuxCopy = false,
            selectionReason = attempt.fallbackNote ?: attempt.encoderInfo.selectionRationale,
            outputContainerInfo = containerInfo
        )
    }

    private fun parseHeadOfFile(file: File): com.example.model.ParsedContainerInfo? {
        return runCatching {
            val max = minOf(file.length(), 1024L * 1024L).toInt()
            if (max < 12) return@runCatching null
            val bytes = ByteArray(max)
            file.inputStream().use { input ->
                var off = 0
                while (off < max) {
                    val r = input.read(bytes, off, max - off)
                    if (r <= 0) break
                    off += r
                }
                IsobmffAtomParser.parse(if (off == max) bytes else bytes.copyOf(off))
            }
        }.getOrNull()
    }

    fun probeEncoderAvailability(): Pair<Boolean, String> {
        val list = MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
        val avcOrHevc = list.firstOrNull { info ->
            info.isEncoder && info.supportedTypes.any { it == "video/hevc" || it == "video/avc" }
        } ?: return false to "No H.264/HEVC encoder found in MediaCodecList."

        val mime = avcOrHevc.supportedTypes.first { it == "video/hevc" || it == "video/avc" }
        return runCatching {
            val codec = MediaCodec.createByCodecName(avcOrHevc.name)
            val fmt = MediaFormat.createVideoFormat(mime, 1280, 720).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, 4_000_000)
                setInteger(MediaFormat.KEY_FRAME_RATE, 30)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            }
            codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.release()
            true to "Verified ${avcOrHevc.name} ($mime) 720p surface configure/release."
        }.getOrElse { err ->
            false to "Codec probe error (${avcOrHevc.name}): ${err.localizedMessage}"
        }
    }

    private fun mapExtractorFlagsToBufferFlags(sampleFlags: Int): Int {
        var flags = 0
        if ((sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
            flags = flags or MediaCodec.BUFFER_FLAG_KEY_FRAME
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            (sampleFlags and MediaExtractor.SAMPLE_FLAG_PARTIAL_FRAME) != 0
        ) {
            flags = flags or MediaCodec.BUFFER_FLAG_PARTIAL_FRAME
        }
        return flags
    }
}
