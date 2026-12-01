package com.example.engine

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale

data class BridgeServerMediaSnapshot(
    val hasMedia: Boolean,
    val fileName: String?,
    val mimeType: String,
    val byteLength: Long,
    val sha256Hex: String?,
    val width: Int,
    val height: Int,
    val fps: Double?,
    val hdrSummary: String,
    val file: File?,
    val uri: Uri?
)

data class ExtensionFeedbackTelemetry(
    val route: String,
    val eventType: String,
    val width: Int?,
    val height: Int?,
    val fps: Double?,
    val byteLength: Long?,
    val codec: String?,
    val statusLabel: String,
    val message: String,
    val timestampMs: Long = System.currentTimeMillis()
)

data class LocalhostBridgeUiState(
    val running: Boolean = false,
    val port: Int = 0,
    val pairingUrl: String? = null,
    val sessionTokenPreview: String? = null,
    val requestsServed: Int = 0,
    val bytesStreamed: Long = 0L,
    val lastClientStatus: String = "Server stopped",
    val feedbackHistory: List<ExtensionFeedbackTelemetry> = emptyList()
)

/**
 * Local loopback HTTP/1.1 bridge server bound strictly to 127.0.0.1.
 * Allows paired desktop/mobile browser extensions (Chrome, Lemur, Firefox)
 * on the same device to fetch verified media manifests, pull 1080p/4K/8K files
 * with HTTP Range (206 Partial Content) streaming, and post inspection feedback.
 */
class LocalhostBridgeServer(
    private val context: Context?,
    private val mediaProvider: () -> BridgeServerMediaSnapshot,
    private val onStateChanged: (LocalhostBridgeUiState) -> Unit,
    private val onFeedbackReceived: (ExtensionFeedbackTelemetry) -> Unit = {}
) {
    private val random = SecureRandom()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null

    @Volatile
    private var sessionToken: String = generateToken()

    @Volatile
    private var currentState: LocalhostBridgeUiState = LocalhostBridgeUiState()

    val isRunning: Boolean
        get() = currentState.running

    val boundPort: Int
        get() = currentState.port

    fun getPairingUrl(): String? = currentState.pairingUrl

    fun start(preferredPort: Int = DEFAULT_PORT): LocalhostBridgeUiState {
        if (currentState.running && serverSocket != null && serverSocket?.isClosed == false) {
            return currentState
        }

        val loopback = InetAddress.getByName("127.0.0.1")
        val socket = try {
            ServerSocket(preferredPort, 32, loopback)
        } catch (_: Exception) {
            ServerSocket(0, 32, loopback)
        }

        sessionToken = generateToken()
        serverSocket = socket
        val actualPort = socket.localPort
        val pairUrl = "http://127.0.0.1:$actualPort/?token=$sessionToken"

        currentState = LocalhostBridgeUiState(
            running = true,
            port = actualPort,
            pairingUrl = pairUrl,
            sessionTokenPreview = "${sessionToken.take(6)}...${sessionToken.takeLast(4)}",
            requestsServed = currentState.requestsServed,
            bytesStreamed = currentState.bytesStreamed,
            lastClientStatus = "Listening on 127.0.0.1:$actualPort (awaiting extension)",
            feedbackHistory = currentState.feedbackHistory
        )
        onStateChanged(currentState)

        acceptJob = scope.launch {
            while (isActive && !socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (_: Exception) {
                    break
                }
                launch {
                    handleClientSafely(client)
                }
            }
        }
        return currentState
    }

    fun rotateToken(): LocalhostBridgeUiState {
        if (!currentState.running) return currentState
        sessionToken = generateToken()
        val pairUrl = "http://127.0.0.1:${currentState.port}/?token=$sessionToken"
        currentState = currentState.copy(
            pairingUrl = pairUrl,
            sessionTokenPreview = "${sessionToken.take(6)}...${sessionToken.takeLast(4)}",
            lastClientStatus = "Rotated session token cleanly"
        )
        onStateChanged(currentState)
        return currentState
    }

    fun stop() {
        acceptJob?.cancel()
        acceptJob = null
        runCatching { serverSocket?.close() }
        serverSocket = null
        currentState = currentState.copy(
            running = false,
            port = 0,
            pairingUrl = null,
            lastClientStatus = "Server stopped"
        )
        onStateChanged(currentState)
    }

    fun shutdown() {
        stop()
        scope.cancel()
    }

    private fun handleClientSafely(socket: Socket) {
        try {
            socket.soTimeout = 15_000
            val input = BufferedInputStream(socket.getInputStream(), 16 * 1024)
            val output = socket.getOutputStream()

            val request = parseHttpRequest(input) ?: return
            val originHeader = request.headers["origin"]
            val corsOrigin = resolveAllowedCorsOrigin(originHeader)

            if (request.method == "OPTIONS") {
                sendOptionsPreflight(output, corsOrigin)
                return
            }

            if (request.path == "/tmx/health") {
                val json = JSONObject().apply {
                    put("ok", true)
                    put("service", "tmx-android-bridge")
                    put("protocol", PROTOCOL_VERSION)
                    put("port", currentState.port)
                    put("hasMedia", mediaProvider().hasMedia)
                }.toString()
                sendJson(output, 200, "OK", json, corsOrigin)
                recordActivity("Extension health ping (/tmx/health)")
                return
            }

            if (!isAuthorized(request)) {
                val err = JSONObject().apply {
                    put("ok", false)
                    put("error", "UNAUTHORIZED")
                    put("detail", "Missing or invalid TMX bridge session token.")
                }.toString()
                sendJson(output, 401, "Unauthorized", err, corsOrigin)
                recordActivity("Rejected unauthorized localhost request (${request.path})")
                return
            }

            when (request.path) {
                "/", "/tmx/manifest", "/tmx/status" -> {
                    val snap = mediaProvider()
                    val payload = buildManifestJson(snap, includeUrls = true)
                    sendJson(output, 200, "OK", payload.toString(), corsOrigin)
                    recordActivity("Served manifest for ${snap.fileName ?: "no file selected"}")
                }

                "/tmx/video" -> {
                    val snap = mediaProvider()
                    if (!snap.hasMedia || snap.byteLength <= 0L) {
                        val err = JSONObject().apply {
                            put("ok", false)
                            put("error", "NO_MEDIA_READY")
                            put("detail", "Select or transcode a video in TMXManager first.")
                        }.toString()
                        sendJson(output, 404, "Not Found", err, corsOrigin)
                        return
                    }
                    streamMediaPayload(
                        output = output,
                        snap = snap,
                        rangeHeader = request.headers["range"],
                        headOnly = request.method == "HEAD",
                        corsOrigin = corsOrigin
                    )
                }

                "/tmx/feedback" -> {
                    if (request.method != "POST") {
                        sendJson(output, 405, "Method Not Allowed", """{"ok":false,"error":"METHOD_NOT_ALLOWED"}""", corsOrigin)
                        return
                    }
                    val bodyStr = request.bodyBytes?.toString(Charsets.UTF_8).orEmpty()
                    val obj = runCatching { JSONObject(bodyStr) }.getOrNull()
                    if (obj == null) {
                        sendJson(output, 400, "Bad Request", """{"ok":false,"error":"INVALID_JSON"}""", corsOrigin)
                        return
                    }
                    val telemetry = ExtensionFeedbackTelemetry(
                        route = obj.optString("route", "/tiktokstudio/content").take(120),
                        eventType = obj.optString("eventType", "VIDEO_SCAN").take(48),
                        width = obj.optInt("width", -1).takeIf { it > 0 },
                        height = obj.optInt("height", -1).takeIf { it > 0 },
                        fps = obj.optDouble("fps", -1.0).takeIf { !it.isNaN() && it > 0.0 },
                        byteLength = obj.optLong("byteLength", -1L).takeIf { it > 0L },
                        codec = obj.optString("codec", "").takeIf { it.isNotBlank() }?.take(48),
                        statusLabel = obj.optString("statusLabel", "INSPECTED").take(48),
                        message = obj.optString("message", "Received scan report").take(320),
                        timestampMs = System.currentTimeMillis()
                    )
                    onFeedbackReceived(telemetry)
                    currentState = currentState.copy(
                        requestsServed = currentState.requestsServed + 1,
                        lastClientStatus = "Feedback: ${telemetry.eventType} (${telemetry.route})",
                        feedbackHistory = (listOf(telemetry) + currentState.feedbackHistory).take(25)
                    )
                    onStateChanged(currentState)
                    sendJson(output, 200, "OK", """{"ok":true,"recorded":true}""", corsOrigin)
                }

                else -> {
                    sendJson(output, 404, "Not Found", """{"ok":false,"error":"NOT_FOUND"}""", corsOrigin)
                }
            }
        } catch (_: Exception) {
            // Connection dropped cleanly by peer
        } finally {
            runCatching { socket.close() }
        }
    }

    private fun buildManifestJson(snap: BridgeServerMediaSnapshot, includeUrls: Boolean): JSONObject {
        val orientation = when {
            snap.width <= 0 || snap.height <= 0 -> "unknown"
            snap.height > snap.width -> "portrait"
            snap.width > snap.height -> "landscape"
            else -> "square"
        }
        val minEdge = minOf(snap.width, snap.height)
        val base = JSONObject().apply {
            put("ok", true)
            put("serverReady", true)
            put("bridgeProtocol", PROTOCOL_VERSION)
            put("hasMedia", snap.hasMedia)
            put("fileName", snap.fileName ?: JSONObject.NULL)
            put("mimeType", snap.mimeType)
            put("byteLength", snap.byteLength)
            put("sha256", snap.sha256Hex ?: JSONObject.NULL)
            put("width", snap.width)
            put("height", snap.height)
            put("fps", snap.fps ?: JSONObject.NULL)
            put("orientation", orientation)
            put("isAtLeast1080p", minEdge >= 1080)
            put("hdrSummary", snap.hdrSummary)
            put("generatedAtMs", System.currentTimeMillis())
        }
        if (includeUrls) {
            base.put("videoUrl", "http://127.0.0.1:${currentState.port}/tmx/video?token=$sessionToken")
            base.put("feedbackUrl", "http://127.0.0.1:${currentState.port}/tmx/feedback?token=$sessionToken")
        }
        return base
    }

    private fun streamMediaPayload(
        output: OutputStream,
        snap: BridgeServerMediaSnapshot,
        rangeHeader: String?,
        headOnly: Boolean,
        corsOrigin: String
    ) {
        val total = snap.byteLength
        val parsedRange = parseByteRange(rangeHeader, total)
        if (rangeHeader != null && parsedRange == null) {
            val headers = buildString {
                append("HTTP/1.1 416 Range Not Satisfiable\r\n")
                append("Content-Range: bytes */$total\r\n")
                appendCorsHeaders(this, corsOrigin)
                append("Connection: close\r\n\r\n")
            }
            output.write(headers.toByteArray(Charsets.US_ASCII))
            output.flush()
            return
        }

        val start = parsedRange?.first ?: 0L
        val end = parsedRange?.second ?: (total - 1L)
        val contentLength = (end - start + 1L).coerceAtLeast(0L)
        val isPartial = parsedRange != null
        val safeName = (snap.fileName ?: "tmx_master.mp4").replace(Regex("[^A-Za-z0-9._-]"), "_")

        val headerStr = buildString {
            append(if (isPartial) "HTTP/1.1 206 Partial Content\r\n" else "HTTP/1.1 200 OK\r\n")
            append("Content-Type: ${snap.mimeType}\r\n")
            append("Accept-Ranges: bytes\r\n")
            append("Content-Length: $contentLength\r\n")
            if (isPartial) {
                append("Content-Range: bytes $start-$end/$total\r\n")
            }
            append("Content-Disposition: attachment; filename=\"$safeName\"\r\n")
            appendCorsHeaders(this, corsOrigin)
            append("Connection: close\r\n\r\n")
        }
        output.write(headerStr.toByteArray(Charsets.US_ASCII))
        output.flush()

        if (headOnly || contentLength <= 0L) {
            recordActivity("Served HEAD for $safeName ($total B)")
            return
        }

        val buf = ByteArray(64 * 1024)
        var remaining = contentLength
        var streamed = 0L

        val backingFile = snap.file
        if (backingFile != null && backingFile.exists()) {
            RandomAccessFile(backingFile, "r").use { raf ->
                raf.seek(start)
                while (remaining > 0L) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val read = raf.read(buf, 0, toRead)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    remaining -= read
                    streamed += read
                }
            }
        } else {
            val uri = snap.uri ?: error("No media source URI or file available.")
            val stream = context?.contentResolver?.openInputStream(uri)
                ?: error("Unable to open ContentResolver stream.")
            stream.use { input ->
                skipFully(input, start)
                while (remaining > 0L) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val read = input.read(buf, 0, toRead)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    remaining -= read
                    streamed += read
                }
            }
        }
        output.flush()

        currentState = currentState.copy(
            requestsServed = currentState.requestsServed + 1,
            bytesStreamed = currentState.bytesStreamed + streamed,
            lastClientStatus = "Streamed ${safeName} (${streamed / 1024} KB)"
        )
        onStateChanged(currentState)
    }

    private fun skipFully(input: InputStream, bytesToSkip: Long) {
        var rem = bytesToSkip
        val discard = ByteArray(16 * 1024)
        while (rem > 0L) {
            val skipped = input.skip(rem)
            if (skipped > 0L) {
                rem -= skipped
            } else {
                val read = input.read(discard, 0, minOf(discard.size.toLong(), rem).toInt())
                if (read <= 0) break
                rem -= read
            }
        }
    }

    private fun isAuthorized(req: ParsedHttpRequest): Boolean {
        val authHeader = req.headers["authorization"]
        val bearer = if (authHeader != null && authHeader.startsWith("Bearer ", ignoreCase = true)) {
            authHeader.substring(7).trim()
        } else {
            null
        }
        val queryTok = req.queryParams["token"]
        val candidate = bearer ?: queryTok ?: return false
        return MessageDigest.isEqual(
            candidate.toByteArray(Charsets.UTF_8),
            sessionToken.toByteArray(Charsets.UTF_8)
        )
    }

    private fun resolveAllowedCorsOrigin(originHeader: String?): String {
        val o = originHeader?.trim().orEmpty()
        if (o.startsWith("chrome-extension://", ignoreCase = true) ||
            o.startsWith("moz-extension://", ignoreCase = true) ||
            o.startsWith("extension://", ignoreCase = true) ||
            o.startsWith("http://127.0.0.1", ignoreCase = true) ||
            o.startsWith("http://localhost", ignoreCase = true) ||
            o.equals("https://www.tiktok.com", ignoreCase = true) ||
            o.equals("https://tiktok.com", ignoreCase = true)
        ) {
            return o
        }
        return "http://127.0.0.1"
    }

    private fun appendCorsHeaders(sb: StringBuilder, corsOrigin: String) {
        sb.append("Access-Control-Allow-Origin: $corsOrigin\r\n")
        sb.append("Vary: Origin\r\n")
        sb.append("Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS\r\n")
        sb.append("Access-Control-Allow-Headers: Content-Type, Authorization, Range\r\n")
        sb.append("Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Disposition\r\n")
        sb.append("Access-Control-Allow-Private-Network: true\r\n")
        sb.append("Cache-Control: no-store\r\n")
    }

    private fun sendOptionsPreflight(output: OutputStream, corsOrigin: String) {
        val headers = buildString {
            append("HTTP/1.1 204 No Content\r\n")
            appendCorsHeaders(this, corsOrigin)
            append("Content-Length: 0\r\n")
            append("Connection: close\r\n\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        output.flush()
    }

    private fun sendJson(
        output: OutputStream,
        status: Int,
        reason: String,
        jsonBody: String,
        corsOrigin: String
    ) {
        val bodyBytes = jsonBody.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status $reason\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${bodyBytes.size}\r\n")
            appendCorsHeaders(this, corsOrigin)
            append("Connection: close\r\n\r\n")
        }
        output.write(headers.toByteArray(Charsets.US_ASCII))
        output.write(bodyBytes)
        output.flush()
    }

    private fun recordActivity(status: String) {
        currentState = currentState.copy(
            requestsServed = currentState.requestsServed + 1,
            lastClientStatus = status
        )
        onStateChanged(currentState)
    }

    private fun generateToken(): String {
        val bytes = ByteArray(16)
        random.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private data class ParsedHttpRequest(
        val method: String,
        val path: String,
        val queryParams: Map<String, String>,
        val headers: Map<String, String>,
        val bodyBytes: ByteArray?
    )

    private fun parseHttpRequest(input: BufferedInputStream): ParsedHttpRequest? {
        val requestLine = readAsciiLine(input) ?: return null
        if (requestLine.isBlank()) return null
        val parts = requestLine.split(" ")
        if (parts.size < 2) return null

        val method = parts[0].uppercase(Locale.US)
        val rawTarget = parts[1]
        val qIdx = rawTarget.indexOf('?')
        val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
        val queryStr = if (qIdx >= 0 && qIdx + 1 < rawTarget.length) rawTarget.substring(qIdx + 1) else ""
        val queryParams = mutableMapOf<String, String>()
        if (queryStr.isNotEmpty()) {
            queryStr.split("&").forEach { pair ->
                val eq = pair.indexOf('=')
                if (eq > 0) {
                    val k = runCatching { URLDecoder.decode(pair.substring(0, eq), "UTF-8") }.getOrDefault(pair.substring(0, eq))
                    val v = runCatching { URLDecoder.decode(pair.substring(eq + 1), "UTF-8") }.getOrDefault(pair.substring(eq + 1))
                    queryParams[k] = v
                }
            }
        }

        val headers = mutableMapOf<String, String>()
        while (true) {
            val line = readAsciiLine(input) ?: break
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) {
                val k = line.substring(0, colon).trim().lowercase(Locale.US)
                val v = line.substring(colon + 1).trim()
                headers[k] = v
            }
        }

        val contentLen = headers["content-length"]?.toIntOrNull()?.coerceIn(0, MAX_FEEDBACK_BODY_BYTES) ?: 0
        val bodyBytes = if (contentLen > 0) {
            val out = ByteArray(contentLen)
            var offset = 0
            while (offset < contentLen) {
                val read = input.read(out, offset, contentLen - offset)
                if (read <= 0) break
                offset += read
            }
            if (offset == contentLen) out else out.copyOf(offset)
        } else {
            null
        }

        return ParsedHttpRequest(method, path, queryParams, headers, bodyBytes)
    }

    private fun readAsciiLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream(128)
        var sawAny = false
        while (baos.size() < 8192) {
            val b = input.read()
            if (b < 0) return if (!sawAny) null else baos.toString("US-ASCII")
            sawAny = true
            if (b == '\n'.code) break
            if (b != '\r'.code) baos.write(b)
        }
        return baos.toString("US-ASCII")
    }

    companion object {
        const val DEFAULT_PORT = 18765
        const val PROTOCOL_VERSION = "tmx-handoff-v2"
        private const val MAX_FEEDBACK_BODY_BYTES = 64 * 1024

        fun parseByteRange(rangeHeader: String?, totalBytes: Long): Pair<Long, Long>? {
            if (rangeHeader.isNullOrBlank() || totalBytes <= 0L) return null
            val trimmed = rangeHeader.trim()
            if (!trimmed.startsWith("bytes=", ignoreCase = true)) return null
            val spec = trimmed.substring(6).split(",")[0].trim()
            val dash = spec.indexOf('-')
            if (dash < 0) return null
            val left = spec.substring(0, dash).trim()
            val right = spec.substring(dash + 1).trim()

            return if (left.isEmpty()) {
                val suffix = right.toLongOrNull() ?: return null
                if (suffix <= 0L) return null
                val start = (totalBytes - suffix).coerceAtLeast(0L)
                start to (totalBytes - 1L)
            } else {
                val start = left.toLongOrNull() ?: return null
                val end = if (right.isEmpty()) totalBytes - 1L else (right.toLongOrNull() ?: return null)
                if (start < 0L || start >= totalBytes || end < start) return null
                start to minOf(end, totalBytes - 1L)
            }
        }
    }
}
