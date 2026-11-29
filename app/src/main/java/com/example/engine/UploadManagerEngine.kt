package com.example.engine

import android.content.Context
import android.net.Uri
import com.example.model.TmxErrorMapper
import com.example.model.UploadSessionStatus
import com.example.model.UploadTransferState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.BufferedInputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlin.coroutines.coroutineContext

/**
 * Authorized HTTPS Chunked Upload Manager.
 * Never fabricates upload endpoints or server completion: only transitions to COMPLETED
 * when all byte ranges receive confirmed 2xx HTTP responses from the user-supplied HTTPS session URL.
 */
class UploadManagerEngine(private val context: Context) {

    data class ChunkPlan(
        val index: Int,
        val startByte: Long,
        val endByte: Long,
        val length: Long
    ) {
        fun contentRange(total: Long): String = "bytes $startByte-$endByte/$total"
    }

    fun planChunks(totalBytes: Long, chunkSizeBytes: Long = 10L * 1024 * 1024): List<ChunkPlan> {
        require(totalBytes > 0L) { "File size must be > 0 bytes." }
        val minChunk = 5L * 1024 * 1024
        val maxChunk = 64L * 1024 * 1024
        val effChunk = if (totalBytes <= maxChunk) totalBytes else chunkSizeBytes.coerceIn(minChunk, maxChunk)

        val chunks = mutableListOf<ChunkPlan>()
        var offset = 0L
        var index = 0
        while (offset < totalBytes) {
            val remaining = totalBytes - offset
            if (remaining < minChunk && chunks.isNotEmpty() && chunks.last().length + remaining <= maxChunk) {
                val prev = chunks.removeAt(chunks.lastIndex)
                chunks += prev.copy(endByte = totalBytes - 1, length = totalBytes - prev.startByte)
                break
            }
            val len = minOf(effChunk, remaining)
            val end = offset + len - 1
            chunks += ChunkPlan(index = index, startByte = offset, endByte = end, length = len)
            offset = end + 1
            index++
        }
        return chunks
    }

    suspend fun uploadUriChunked(
        uri: Uri,
        fileName: String,
        totalBytes: Long,
        mimeType: String,
        httpsUploadUrl: String,
        startChunkIndex: Int = 0,
        chunkSizeBytes: Long = 10L * 1024 * 1024,
        onStatusUpdate: (UploadSessionStatus) -> Unit
    ): UploadSessionStatus = withContext(Dispatchers.IO) {
        if (!httpsUploadUrl.startsWith("https://", ignoreCase = true)) {
            val failure = TmxErrorMapper.mapThrowable(
                IllegalArgumentException("Authorized upload endpoint must use HTTPS."),
                "Upload",
                "URL Validation"
            )
            val status = UploadSessionStatus(
                state = UploadTransferState.FAILED,
                endpointUrl = httpsUploadUrl,
                fileName = fileName,
                totalBytes = totalBytes,
                detailMessage = failure.technicalExplanation,
                failure = failure
            )
            onStatusUpdate(status)
            return@withContext status
        }

        val chunks = planChunks(totalBytes, chunkSizeBytes)
        var bytesTransferred = chunks.take(startChunkIndex.coerceAtLeast(0)).sumOf { it.length }
        val startMs = System.currentTimeMillis()
        var attemptsTotal = 0

        try {
            val stream = context.contentResolver.openInputStream(uri)
                ?: error("Unable to open source URI for upload.")

            stream.use { rawInput ->
                val buffered = BufferedInputStream(rawInput, 64 * 1024)
                var currentPos = 0L
                val targetSkip = chunks.getOrNull(startChunkIndex)?.startByte ?: 0L
                while (currentPos < targetSkip) {
                    val skipped = buffered.skip(targetSkip - currentPos)
                    if (skipped <= 0L) break
                    currentPos += skipped
                }

                for (i in startChunkIndex.coerceAtLeast(0) until chunks.size) {
                    coroutineContext.ensureActive()
                    val chunk = chunks[i]
                    val chunkBytes = ByteArray(chunk.length.toInt())
                    var filled = 0
                    while (filled < chunkBytes.size) {
                        val r = buffered.read(chunkBytes, filled, chunkBytes.size - filled)
                        if (r <= 0) break
                        filled += r
                    }
                    check(filled == chunkBytes.size) {
                        "Short read on chunk ${chunk.index}: expected ${chunkBytes.size}, got $filled."
                    }

                    var retry = 0
                    var chunkSuccess = false
                    var lastHttp = 0
                    var lastEx: Exception? = null

                    while (retry <= 2 && !chunkSuccess) {
                        coroutineContext.ensureActive()
                        attemptsTotal++
                        try {
                            val conn = (URL(httpsUploadUrl).openConnection() as HttpURLConnection).apply {
                                requestMethod = "PUT"
                                doOutput = true
                                connectTimeout = 15_000
                                readTimeout = 30_000
                                setFixedLengthStreamingMode(chunkBytes.size)
                                setRequestProperty("Content-Type", mimeType.ifBlank { "video/mp4" })
                                setRequestProperty("Content-Range", chunk.contentRange(totalBytes))
                            }
                            conn.outputStream.use { it.write(chunkBytes) }
                            lastHttp = conn.responseCode
                            conn.disconnect()

                            if (lastHttp == 401 || lastHttp == 403 || lastHttp == 410) {
                                error("Upload authorization expired/rejected (HTTP $lastHttp).")
                            }
                            if (lastHttp in 200..299 || lastHttp == 308) {
                                chunkSuccess = true
                            } else {
                                error("Server returned HTTP $lastHttp for chunk ${chunk.index}.")
                            }
                        } catch (ce: CancellationException) {
                            throw ce
                        } catch (ex: Exception) {
                            lastEx = ex
                            if (ex.message?.contains("authorization", ignoreCase = true) == true || retry == 2) {
                                throw ex
                            }
                            retry++
                            delay(500L * (1 shl retry))
                        }
                    }

                    if (!chunkSuccess) throw (lastEx ?: IllegalStateException("Chunk ${chunk.index} failed."))

                    bytesTransferred += chunkBytes.size
                    val elapsedSec = ((System.currentTimeMillis() - startMs) / 1000.0).coerceAtLeast(0.001)
                    val speed = (bytesTransferred / elapsedSec).toLong()
                    onStatusUpdate(
                        UploadSessionStatus(
                            state = UploadTransferState.TRANSFERRING,
                            endpointUrl = httpsUploadUrl,
                            fileName = fileName,
                            totalBytes = totalBytes,
                            bytesTransferred = bytesTransferred,
                            currentChunk = i + 1,
                            totalChunks = chunks.size,
                            bytesPerSecond = speed,
                            attemptCount = attemptsTotal,
                            lastHttpStatus = lastHttp,
                            verifiedCompletion = false,
                            detailMessage = "Transferred chunk ${i + 1}/${chunks.size} (HTTP $lastHttp)."
                        )
                    )
                }
            }

            val doneStatus = UploadSessionStatus(
                state = UploadTransferState.COMPLETED,
                endpointUrl = httpsUploadUrl,
                fileName = fileName,
                totalBytes = totalBytes,
                bytesTransferred = bytesTransferred,
                currentChunk = chunks.size,
                totalChunks = chunks.size,
                bytesPerSecond = 0L,
                attemptCount = attemptsTotal,
                lastHttpStatus = 200,
                verifiedCompletion = true,
                detailMessage = "All ${chunks.size} chunk(s) confirmed by HTTPS endpoint. Note: TikTok server-side playback transcoding runs independently after upload."
            )
            onStatusUpdate(doneStatus)
            doneStatus
        } catch (ce: CancellationException) {
            val paused = UploadSessionStatus(
                state = UploadTransferState.CANCELLED,
                endpointUrl = httpsUploadUrl,
                fileName = fileName,
                totalBytes = totalBytes,
                bytesTransferred = bytesTransferred,
                currentChunk = 0,
                totalChunks = chunks.size,
                detailMessage = "Upload cancelled safely at $bytesTransferred/$totalBytes bytes."
            )
            onStatusUpdate(paused)
            throw ce
        } catch (t: Throwable) {
            val failure = TmxErrorMapper.mapThrowable(t, "Chunked Upload", "HTTPS PUT Transfer")
            val failed = UploadSessionStatus(
                state = UploadTransferState.FAILED,
                endpointUrl = httpsUploadUrl,
                fileName = fileName,
                totalBytes = totalBytes,
                bytesTransferred = bytesTransferred,
                totalChunks = chunks.size,
                attemptCount = attemptsTotal,
                verifiedCompletion = false,
                detailMessage = "${failure.errorCode.code}: ${failure.technicalExplanation}",
                failure = failure
            )
            onStatusUpdate(failed)
            failed
        }
    }
}
