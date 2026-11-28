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
import java.security.MessageDigest
import kotlin.coroutines.coroutineContext
import kotlin.math.roundToInt

class LocalTranscodeEngine(
    private val context: Context,
    private val capabilityDetector: DeviceCapabilityDetector
) {

    suspend fun transcode(
        source: MediaInspectionResult,
        config: TranscodeConfig,
        hardwareProfile: DeviceHardwareProfile,
        executionMode: ExecutionMode,
        thermalGuardEnabled: Boolean,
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

        val notes = mutableListOf<String>()
        notes.addAll(validation.warnings)
        if (!config.container.muxerNativeSupported) {
            notes += "Container switched to MP4 for native MediaMuxer compatibility; use FFmpeg CLI in Services for ${config.container.label}."
        }

        val (targetW, targetH) = resolveDimensions(source, config)
        val targetFps = validation.effectiveFps
        var targetBitrateBps = validation.effectiveBitrateBps

        if (thermalGuardEnabled && hardwareProfile.thermalStatusCode >= 3) {
            targetBitrateBps = (targetBitrateBps * 0.6).toLong().coerceAtLeast(4_000_000L)
            notes += "Thermal guard reduced bitrate due to ${hardwareProfile.thermalStatusLabel} device temperature."
        }

        val selectedEncoder = selectEncoder(config.codec, hardwareProfile, executionMode)
            ?: error("No compatible encoder available for ${config.codec.displayName}.")

        val startTimeMs = System.currentTimeMillis()
        try {
            val report = if (source.kind == MediaInputKind.IMAGE) {
                encodeImageToVideo(
                    sourceUri = source.uri,
                    outFile = outFile,
                    width = targetW,
                    height = targetH,
                    fps = targetFps,
                    bitrateBps = targetBitrateBps,
                    durationSec = config.imageDurationSeconds.coerceIn(1, 60),
                    config = config,
                    encoderInfo = selectedEncoder,
                    notes = notes,
                    startTimeMs = startTimeMs,
                    onProgress = onProgress
                )
            } else {
                encodeVideoToVideo(
                    source = source,
                    outFile = outFile,
                    width = targetW,
                    height = targetH,
                    fps = targetFps,
                    bitrateBps = targetBitrateBps,
                    config = config,
                    encoderInfo = selectedEncoder,
                    notes = notes,
                    startTimeMs = startTimeMs,
                    onProgress = onProgress
                )
            }
            report
        } catch (ce: CancellationException) {
            outFile.delete()
            throw ce
        } catch (t: Throwable) {
            outFile.delete()
            throw t
        }
    }

    private suspend fun encodeImageToVideo(
        sourceUri: Uri,
        outFile: File,
        width: Int,
        height: Int,
        fps: Int,
        bitrateBps: Long,
        durationSec: Int,
        config: TranscodeConfig,
        encoderInfo: CodecCapabilityInfo,
        notes: MutableList<String>,
        startTimeMs: Long,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport {
        val rawBitmap = decodeBitmap(sourceUri)
        val scaledBitmap = Bitmap.createScaledBitmap(rawBitmap, width, height, true)
        if (scaledBitmap !== rawBitmap) rawBitmap.recycle()

        val format = createVideoFormat(config.codec.mimeType, width, height, fps, bitrateBps, config, encoderInfo)
        val encoder = MediaCodec.createByCodecName(encoderInfo.name)
        var muxer: MediaMuxer? = null
        var egl: EglTranscodeSurface? = null

        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val inputSurface = encoder.createInputSurface()
            encoder.start()

            egl = EglTranscodeSurface(inputSurface)
            egl.uploadBitmap(scaledBitmap)
            scaledBitmap.recycle()

            val muxerFormat = if (config.container.extension == "webm" && config.codec == VideoCodecType.AV1) {
                MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM
            } else {
                MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4
            }
            muxer = MediaMuxer(outFile.absolutePath, muxerFormat)

            val totalFrames = (fps * durationSec).coerceAtLeast(1)
            val bufferInfo = MediaCodec.BufferInfo()
            var trackIndex = -1
            var muxerStarted = false
            var encodedBytes = 0L

            for (frameIdx in 0 until totalFrames) {
                coroutineContext.ensureActive()

                val ptsNs = (frameIdx.toLong() * 1_000_000_000L) / fps
                val motionScale = if (config.imageMotionBoost) {
                    1.0f + (0.06f * (frameIdx.toFloat() / totalFrames.toFloat()))
                } else {
                    1.0f
                }
                val gain = when (config.hdrMode) {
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
                encoderInfo = encoderInfo,
                durationMs = durationSec * 1000L,
                elapsedMs = System.currentTimeMillis() - startTimeMs,
                notes = notes
            )
        } finally {
            runCatching { encoder.stop() }
            runCatching { encoder.release() }
            runCatching { egl?.release() }
            runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
    }

    private suspend fun encodeVideoToVideo(
        source: MediaInspectionResult,
        outFile: File,
        width: Int,
        height: Int,
        fps: Int,
        bitrateBps: Long,
        config: TranscodeConfig,
        encoderInfo: CodecCapabilityInfo,
        notes: MutableList<String>,
        startTimeMs: Long,
        onProgress: (TranscodeJobState.Processing) -> Unit
    ): TranscodeReport {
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
            } else if (audioTrackIdx < 0 && mime.startsWith("audio/")) {
                audioTrackIdx = i
                audioFormat = fmt
            }
        }

        require(videoTrackIdx >= 0 && videoFormat != null) { "Source contains no decodable video track." }

        val encFormat = createVideoFormat(config.codec.mimeType, width, height, fps, bitrateBps, config, encoderInfo)
        val encoder = MediaCodec.createByCodecName(encoderInfo.name)
        val decoderMime = videoFormat.getString(MediaFormat.KEY_MIME)!!
        val decoder = MediaCodec.createDecoderByType(decoderMime)
        var muxer: MediaMuxer? = null
        var egl: EglTranscodeSurface? = null

        try {
            encoder.configure(encFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            val encInputSurface = encoder.createInputSurface()
            encoder.start()

            egl = EglTranscodeSurface(encInputSurface)
            val frameLock = Object()
            var frameAvailable = false
            val decSurface = egl.createDecoderInputSurface {
                synchronized(frameLock) {
                    frameAvailable = true
                    frameLock.notifyAll()
                }
            }

            decoder.configure(videoFormat, decSurface, null, 0)
            decoder.start()

            muxer = MediaMuxer(outFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            extractor.selectTrack(videoTrackIdx)
            val durationMs = source.durationMs ?: 5000L
            val estimatedFrames = ((durationMs / 1000.0) * fps).roundToInt().coerceAtLeast(1)

            val decInfo = MediaCodec.BufferInfo()
            val encInfo = MediaCodec.BufferInfo()
            var encVideoTrack = -1
            var encAudioTrack = -1
            var muxerStarted = false
            var inputDone = false
            var decodeDone = false
            var frameCount = 0
            var bytesWritten = 0L

            // Pre-add audio track if present so muxer starts once video track format is ready
            val pendingAudioFormat = audioFormat
            val gain = if (config.hdrMode == HdrMode.HDR10 || config.hdrMode == HdrMode.DOLBY_VISION_COMPAT) {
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

            // Copy audio track passthrough if muxer started and audio track exists
            if (muxerStarted && audioTrackIdx >= 0 && encAudioTrack >= 0) {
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
                    audioInfo.flags = extractor.sampleFlags
                    muxer.writeSampleData(encAudioTrack, audioBuf, audioInfo)
                    extractor.advance()
                }
            } else if (audioTrackIdx >= 0 && encAudioTrack < 0) {
                notes += "Source audio format could not be muxed directly into MP4; video track completed."
            }

            return finalizeReport(
                outFile = outFile,
                width = width,
                height = height,
                fps = fps,
                config = config,
                encoderInfo = encoderInfo,
                durationMs = durationMs,
                elapsedMs = System.currentTimeMillis() - startTimeMs,
                notes = notes
            )
        } finally {
            runCatching { decoder.stop() }
            runCatching { decoder.release() }
            runCatching { encoder.stop() }
            runCatching { encoder.release() }
            runCatching { egl?.release() }
            runCatching { extractor.release() }
            runCatching { muxer?.stop() }
            runCatching { muxer?.release() }
        }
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

    private fun createVideoFormat(
        mimeType: String,
        width: Int,
        height: Int,
        fps: Int,
        bitrateBps: Long,
        config: TranscodeConfig,
        encoderInfo: CodecCapabilityInfo
    ): MediaFormat {
        return MediaFormat.createVideoFormat(mimeType, width, height).apply {
            setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
            setInteger(MediaFormat.KEY_BIT_RATE, bitrateBps.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
            setInteger(MediaFormat.KEY_FRAME_RATE, fps)
            setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                when (config.hdrMode) {
                    HdrMode.HDR10, HdrMode.DOLBY_VISION_COMPAT -> {
                        setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT2020)
                        setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_ST2084)
                        setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
                        if (encoderInfo.supports10BitHdr && mimeType == MediaFormat.MIMETYPE_VIDEO_HEVC) {
                            setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10)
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
        // MediaCodec requires even dimensions (multiple of 2; align to 16 for universal hardware support)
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

    private fun finalizeReport(
        outFile: File,
        width: Int,
        height: Int,
        fps: Int,
        config: TranscodeConfig,
        encoderInfo: CodecCapabilityInfo,
        durationMs: Long,
        elapsedMs: Long,
        notes: List<String>
    ): TranscodeReport {
        val size = outFile.length()
        val digest = MessageDigest.getInstance("SHA-256")
        outFile.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val r = input.read(buf)
                if (r <= 0) break
                digest.update(buf, 0, r)
            }
        }
        val sha256 = digest.digest().joinToString("") { "%02x".format(it) }
        val actualMbps = if (durationMs > 0) (size * 8.0) / (durationMs * 1000.0) else config.bitrateMbps

        val retriever = MediaMetadataRetriever()
        val verifiedDuration = runCatching {
            retriever.setDataSource(outFile.absolutePath)
            retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: durationMs
        }.getOrDefault(durationMs).also {
            runCatching { retriever.release() }
        }

        val hdrNote = when {
            config.hdrMode == HdrMode.HDR10 && encoderInfo.supports10BitHdr -> "HDR10 (BT.2020 PQ 10-bit)"
            config.hdrMode == HdrMode.DOLBY_VISION_COMPAT -> "Dolby Vision Compat / ${if (encoderInfo.supports10BitHdr) "10-bit HDR10 Base" else "BT.2020 Metadata"}"
            config.hdrMode == HdrMode.HLG -> "HLG (BT.2020)"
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
            encoderUsed = encoderInfo.name,
            hardwareAccelerated = encoderInfo.isHardwareAccelerated,
            hdrPreservedOrApplied = hdrNote,
            durationMs = verifiedDuration,
            elapsedMs = elapsedMs,
            sha256Hex = sha256,
            notes = notes
        )
    }

    /**
     * Runs a quick real MediaCodec configure/release probe for DiagnosticsRunner without mock fakes.
     */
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
}
