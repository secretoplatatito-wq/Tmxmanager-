package com.example.engine

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

class ExtensionPackager(private val context: Context) {

    companion object {
        const val XPI_ASSET_NAME = "tmx-tiktok-hq-bridge.xpi"
        const val ZIP_ASSET_NAME = "tmx-tiktok-hq-bridge.zip"
        const val LEMUR_ZIP_ASSET_NAME = "tmx-tiktok-hq-bridge-lemur.zip"
        const val LEMUR_CRX_ASSET_NAME = "tmx-tiktok-hq-bridge-lemur.crx"
    }

    suspend fun getAssetSizeAndHash(assetName: String): Pair<Long, String> = withContext(Dispatchers.IO) {
        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        context.assets.open(assetName).use { input ->
            val buf = ByteArray(16 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
                total += read
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        total to hex
    }

    suspend fun copyAssetToUri(assetName: String, destinationUri: Uri): Long = withContext(Dispatchers.IO) {
        var total = 0L
        context.assets.open(assetName).use { input ->
            context.contentResolver.openOutputStream(destinationUri)?.use { output ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    total += read
                }
                output.flush()
            } ?: error("Unable to open destination URI for writing.")
        }
        total
    }

    suspend fun stageAssetForShare(assetName: String): Uri = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "tmx_exports").apply { mkdirs() }
        val outFile = File(dir, assetName)
        context.assets.open(assetName).use { input ->
            outFile.outputStream().use { output ->
                input.copyTo(output)
            }
        }
        FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
    }

    fun getShareUriForFile(file: File): Uri {
        return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    }
}
