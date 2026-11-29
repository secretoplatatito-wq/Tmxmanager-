package com.example.engine

import android.content.Context
import android.net.Uri
import com.example.model.IntegrityVerificationResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import kotlin.coroutines.coroutineContext

/**
 * Streaming, bounded-memory cryptographic integrity engine.
 * Never loads entire files into RAM. Never mislabels sampled fingerprints as full hashes.
 */
object Sha256IntegrityEngine {

    private const val BUFFER_SIZE = 64 * 1024

    suspend fun hashStream(
        input: InputStream,
        expectedTotalBytes: Long = -1L,
        chunkSizeBytes: Int? = null,
        onProgress: ((bytesRead: Long, totalBytes: Long) -> Unit)? = null
    ): IntegrityVerificationResult = withContext(Dispatchers.IO) {
        val startMs = System.currentTimeMillis()
        val fullDigest = MessageDigest.getInstance("SHA-256")
        val chunkDigest = if (chunkSizeBytes != null && chunkSizeBytes > 0) MessageDigest.getInstance("SHA-256") else null
        val chunkHashes = mutableListOf<String>()

        val buf = ByteArray(BUFFER_SIZE)
        var totalRead = 0L
        var currentChunkBytes = 0

        while (true) {
            coroutineContext.ensureActive()
            val read = input.read(buf)
            if (read <= 0) break

            fullDigest.update(buf, 0, read)

            if (chunkDigest != null && chunkSizeBytes != null && chunkSizeBytes > 0) {
                var offset = 0
                while (offset < read) {
                    val roomInChunk = chunkSizeBytes - currentChunkBytes
                    val take = minOf(roomInChunk, read - offset)
                    chunkDigest.update(buf, offset, take)
                    currentChunkBytes += take
                    offset += take
                    if (currentChunkBytes == chunkSizeBytes) {
                        chunkHashes += chunkDigest.digest().toHexString()
                        chunkDigest.reset()
                        currentChunkBytes = 0
                    }
                }
            }

            totalRead += read
            onProgress?.invoke(totalRead, expectedTotalBytes)
        }

        if (chunkDigest != null && currentChunkBytes > 0) {
            chunkHashes += chunkDigest.digest().toHexString()
        }

        val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
        IntegrityVerificationResult(
            sha256Hex = fullDigest.digest().toHexString(),
            byteLength = totalRead,
            verifiedFullBytes = true,
            isSampledFingerprint = false,
            elapsedMs = elapsed,
            chunkSizeBytes = chunkSizeBytes,
            chunkHashes = chunkHashes
        )
    }

    suspend fun hashFile(
        file: File,
        chunkSizeBytes: Int? = null,
        onProgress: ((bytesRead: Long, totalBytes: Long) -> Unit)? = null
    ): IntegrityVerificationResult {
        require(file.exists() && file.canRead()) { "Input file unavailable for SHA-256: ${file.name}" }
        return file.inputStream().use { stream ->
            hashStream(stream, file.length(), chunkSizeBytes, onProgress)
        }
    }

    suspend fun hashUri(
        context: Context,
        uri: Uri,
        expectedTotalBytes: Long = -1L,
        chunkSizeBytes: Int? = null,
        onProgress: ((bytesRead: Long, totalBytes: Long) -> Unit)? = null
    ): IntegrityVerificationResult = withContext(Dispatchers.IO) {
        val stream = context.contentResolver.openInputStream(uri)
            ?: error("Unable to open input stream for URI integrity verification.")
        stream.use { input ->
            hashStream(input, expectedTotalBytes, chunkSizeBytes, onProgress)
        }
    }

    fun hashByteArray(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256")
        digest.update(bytes)
        return digest.digest().toHexString()
    }

    private fun ByteArray.toHexString(): String = joinToString("") { "%02x".format(it) }
}
