package com.example.engine

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.graphics.scale
import com.example.model.ImageConversionResult
import com.example.model.ImageExportFormat
import com.example.model.ImageInspectionDetail
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.coroutines.coroutineContext

/**
 * Local Image Processing Laboratory supporting JPEG, PNG, WebP (lossless/lossy),
 * and OS-supported AVIF/HEIF decoding, EXIF reading, resizing, and SHA-256 verification.
 */
class ImageLabEngine(private val context: Context) {

    suspend fun inspectImage(uri: Uri): ImageInspectionDetail = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri) ?: "image/*"
        var name = "image_asset"
        var size = 0L

        resolver.query(uri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val nIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sIdx = c.getColumnIndex(OpenableColumns.SIZE)
                if (nIdx >= 0) name = c.getString(nIdx) ?: name
                if (sIdx >= 0 && !c.isNull(sIdx)) size = c.getLong(sIdx)
            }
        }

        val integrity = Sha256IntegrityEngine.hashUri(context, uri, size)
        val actualSize = if (size > 0) size else integrity.byteLength

        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }

        val exifMap = linkedMapOf<String, String>()
        readExifTags(uri, exifMap)

        val colorSpace = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            opts.outColorSpace?.name ?: "sRGB / Unknown"
        } else {
            "sRGB"
        }

        ImageInspectionDetail(
            uri = uri,
            displayName = name,
            mimeType = opts.outMimeType ?: mime,
            width = opts.outWidth.coerceAtLeast(0),
            height = opts.outHeight.coerceAtLeast(0),
            fileSizeBytes = actualSize,
            colorSpace = colorSpace,
            exifSummary = exifMap,
            sha256Hex = integrity.sha256Hex
        )
    }

    suspend fun convertImage(
        detail: ImageInspectionDetail,
        targetFormat: ImageExportFormat,
        quality: Int,
        targetWidth: Int?,
        targetHeight: Int?
    ): ImageConversionResult = withContext(Dispatchers.Default) {
        val startMs = System.currentTimeMillis()
        coroutineContext.ensureActive()

        val rawBitmap = decodeBitmap(detail.uri)
        val finalW = (targetWidth ?: rawBitmap.width).coerceIn(16, 8192)
        val finalH = (targetHeight ?: rawBitmap.height).coerceIn(16, 8192)
        val bitmap = if (finalW != rawBitmap.width || finalH != rawBitmap.height) {
            rawBitmap.scale(finalW, finalH, true).also {
                if (it !== rawBitmap) rawBitmap.recycle()
            }
        } else {
            rawBitmap
        }

        val outDir = File(context.filesDir, "tmx_outputs").apply { mkdirs() }
        val base = detail.displayName.substringBeforeLast('.').replace(Regex("[^A-Za-z0-9._-]"), "_")
        val outFile = File(outDir, "IMG_${base}_${System.currentTimeMillis()}.${targetFormat.extension}")

        val compressFormat = when (targetFormat) {
            ImageExportFormat.PNG -> Bitmap.CompressFormat.PNG
            ImageExportFormat.JPEG -> Bitmap.CompressFormat.JPEG
            ImageExportFormat.WEBP_LOSSLESS -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSLESS
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
            ImageExportFormat.WEBP_LOSSY -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Bitmap.CompressFormat.WEBP_LOSSY
            } else {
                @Suppress("DEPRECATION")
                Bitmap.CompressFormat.WEBP
            }
        }

        val clampedQuality = if (targetFormat.supportsLossless) 100 else quality.coerceIn(10, 100)
        try {
            outFile.outputStream().use { out ->
                val ok = bitmap.compress(compressFormat, clampedQuality, out)
                check(ok) { "Bitmap compression failed for ${targetFormat.label}" }
            }
        } finally {
            bitmap.recycle()
        }

        val integrity = Sha256IntegrityEngine.hashFile(outFile)
        ImageConversionResult(
            outputFilePath = outFile.absolutePath,
            outputName = outFile.name,
            format = targetFormat,
            outputWidth = finalW,
            outputHeight = finalH,
            sourceSizeBytes = detail.fileSizeBytes,
            outputSizeBytes = outFile.length(),
            sha256Hex = integrity.sha256Hex,
            elapsedMs = (System.currentTimeMillis() - startMs).coerceAtLeast(1L)
        )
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
            } ?: error("Unable to decode image URI.")
        }
    }

    @SuppressLint("ExifInterface")
    private fun readExifTags(uri: Uri, exifMap: MutableMap<String, String>) {
        runCatching {
            context.contentResolver.openInputStream(uri)?.use { stream ->
                val exif = ExifInterface(stream)
                val tags = listOf(
                    ExifInterface.TAG_MAKE to "Camera Make",
                    ExifInterface.TAG_MODEL to "Camera Model",
                    ExifInterface.TAG_DATETIME_ORIGINAL to "Captured",
                    ExifInterface.TAG_ORIENTATION to "Orientation",
                    ExifInterface.TAG_ISO_SPEED_RATINGS to "ISO",
                    ExifInterface.TAG_F_NUMBER to "Aperture",
                    ExifInterface.TAG_COLOR_SPACE to "EXIF ColorSpace"
                )
                for ((tag, label) in tags) {
                    exif.getAttribute(tag)?.takeIf { it.isNotBlank() }?.let { v ->
                        exifMap[label] = v
                    }
                }
            }
        }
    }
}
