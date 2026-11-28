import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { GeminiSemanticResolver } from "./src/services/semantic/GeminiSemanticResolver";
import { DEFAULT_SEMANTIC_MODEL } from "./src/services/semantic/SemanticPrompt";
import { parseSemanticResolutionInput, SemanticSchemaError } from "./src/services/semantic/SemanticResolutionSchema";
import { resolveAndValidateSemanticReferences } from "./src/services/semantic/SemanticResolver";
import { SemanticResolverError } from "./src/services/semantic/SemanticResolverError";
import { isAllowedHrssFetchUrl } from "./src/utils/urlSafety";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_FETCH_REDIRECTS = 3;
const MAX_FETCH_BYTES = 5 * 1024 * 1024;

app.use(express.json({ limit: "5mb" }));
app.use(express.urlencoded({ extended: true, limit: "5mb" }));

let semanticResolver: GeminiSemanticResolver | null = null;
function getSemanticResolver(): GeminiSemanticResolver {
  if (!semanticResolver) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new SemanticResolverError("provider_error", "Gemini semantic resolver is not configured");
    }
    semanticResolver = new GeminiSemanticResolver({
      apiKey,
      modelName: DEFAULT_SEMANTIC_MODEL,
    });
  }
  return semanticResolver;
}

// Health check endpoint
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.post("/api/semantic/resolve", async (req, res) => {
  const startedAt = Date.now();
  let caseId = "unknown";
  let fragmentCount = 0;
  try {
    const input = parseSemanticResolutionInput(req.body);
    caseId = input.caseId;
    fragmentCount = input.unresolvedFragments.length;
    const result = await resolveAndValidateSemanticReferences(getSemanticResolver(), input);
    console.info("[SemanticResolver]", {
      caseId,
      fragmentCount,
      provider: "gemini",
      model: DEFAULT_SEMANTIC_MODEL,
      latencyMs: Date.now() - startedAt,
      accepted: result.accepted.length,
      humanReview: result.humanReview.length,
      rejected: result.rejected.length,
      errorCode: result.errorCode,
    });
    return res.json(result);
  } catch (error) {
    const isSchema = error instanceof SemanticSchemaError;
    const code = isSchema ? "schema_invalid" : (error as { code?: string })?.code || "provider_error";
    console.warn("[SemanticResolver]", {
      caseId,
      fragmentCount,
      provider: "gemini",
      latencyMs: Date.now() - startedAt,
      errorCode: code,
    });
    return res.status(isSchema ? 400 : 503).json({
      error: { code, message: isSchema ? "Invalid semantic resolution input" : "Semantic resolver unavailable" },
    });
  }
});

async function fetchWithValidatedRedirects(initialUrl: string, signal: AbortSignal): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_FETCH_REDIRECTS; hop++) {
    if (!isAllowedHrssFetchUrl(currentUrl)) {
      throw Object.assign(new Error("Redirect target domain is not allowed"), { code: "DOMAIN_NOT_ALLOWED" });
    }
    const response = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept":
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
      },
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return { response, finalUrl: currentUrl };
      }
      if (hop === MAX_FETCH_REDIRECTS) {
        throw Object.assign(new Error("Too many redirects"), { code: "TOO_MANY_REDIRECTS" });
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw Object.assign(new Error("Too many redirects"), { code: "TOO_MANY_REDIRECTS" });
}

async function readBoundedArrayBuffer(response: Response, maxBytes: number): Promise<ArrayBuffer> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw Object.assign(new Error("Upstream response exceeds size limit"), { code: "RESPONSE_TOO_LARGE" });
  }
  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw Object.assign(new Error("Upstream response exceeds size limit"), { code: "RESPONSE_TOO_LARGE" });
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw Object.assign(new Error("Upstream response exceeds size limit"), { code: "RESPONSE_TOO_LARGE" });
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

// Server-side document fetch endpoint for Shenzhen HRSS public records (POST only, HTTPS-only allowlist, safe redirects, bounded body)
app.post("/api/fetch-document", async (req, res) => {
  const requestStartTime = new Date().toISOString();
  const startMs = Date.now();
  const targetUrl = req.body?.url as string;

  if (!targetUrl || typeof targetUrl !== "string") {
    return res.status(400).json({
      success: false,
      errorType: "INVALID_REQUEST",
      message: "缺少目标 URL 参数 (url)",
    });
  }

  if (!isAllowedHrssFetchUrl(targetUrl)) {
    console.warn(`[ServerFetch] [${requestStartTime}] 非法目标域名拦截: ${targetUrl}`);
    return res.status(403).json({
      success: false,
      errorType: "DOMAIN_NOT_ALLOWED",
      message: "目标域名不在允许名单内（仅允许 HTTPS 访问 hrss.sz.gov.cn 官方站点）",
    });
  }

  const controller = new AbortController();
  const timeoutMs = 15000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const { response: upstreamResponse, finalUrl } = await fetchWithValidatedRedirects(targetUrl, controller.signal);
    clearTimeout(timeoutId);

    const responseHeaders: Record<string, string> = {};
    upstreamResponse.headers.forEach((val, key) => {
      responseHeaders[key] = val;
    });

    if (upstreamResponse.status === 429) {
      return res.status(429).json({
        success: false,
        errorType: "RATE_LIMITED",
        message: "目标政务网站返回访问频率限制 (HTTP 429 Too Many Requests)",
        status: 429,
      });
    }

    if (upstreamResponse.status === 403) {
      return res.status(403).json({
        success: false,
        errorType: "ACCESS_FORBIDDEN",
        message: "目标政务网站拒绝访问 (HTTP 403 Forbidden)",
        status: 403,
      });
    }

    if (!upstreamResponse.ok) {
      return res.status(upstreamResponse.status >= 400 && upstreamResponse.status < 600 ? upstreamResponse.status : 502).json({
        success: false,
        errorType: "HTTP_STATUS_ERROR",
        message: `目标政务网站响应异常: HTTP ${upstreamResponse.status}`,
        status: upstreamResponse.status,
      });
    }

    const buffer = await readBoundedArrayBuffer(upstreamResponse, MAX_FETCH_BYTES);
    const contentType = upstreamResponse.headers.get("content-type") || "";

    let html = "";
    if (/charset=(gbk|gb2312)/i.test(contentType)) {
      try {
        html = new TextDecoder("gbk").decode(buffer);
      } catch {
        html = new TextDecoder("utf-8").decode(buffer);
      }
    } else {
      html = new TextDecoder("utf-8").decode(buffer);
      if (/<meta[^>]*charset=["']?(gbk|gb2312)/i.test(html)) {
        try {
          html = new TextDecoder("gbk").decode(buffer);
        } catch {}
      }
    }

    return res.json({
      success: true,
      url: finalUrl,
      status: upstreamResponse.status,
      contentType: contentType || "text/html",
      html,
      responseHeaders,
    });
  } catch (error: unknown) {
    clearTimeout(timeoutId);
    const durationMs = Date.now() - startMs;
    const candidate = error as { code?: string; name?: string; message?: string };
    const errCode = candidate?.code || "";
    console.error(`[ServerFetch] [${requestStartTime}] (${durationMs}ms) ${errCode || candidate?.name || "Error"}: ${candidate?.message || "unknown"}`);

    if (errCode === "DOMAIN_NOT_ALLOWED") {
      return res.status(403).json({
        success: false,
        errorType: "DOMAIN_NOT_ALLOWED",
        message: "重定向目标域名不在允许名单内",
      });
    }
    if (errCode === "RESPONSE_TOO_LARGE") {
      return res.status(413).json({
        success: false,
        errorType: "RESPONSE_TOO_LARGE",
        message: "目标文档体积超过服务端允许上限",
      });
    }
    const isTimeout = candidate?.name === "AbortError" || errCode === "ETIMEDOUT";
    return res.status(isTimeout ? 504 : 502).json({
      success: false,
      errorType: isTimeout ? "CONNECTION_TIMEOUT" : "FETCH_FAILED",
      message: isTimeout ? "连接目标政务网站超时" : "服务端请求目标网站失败",
      timestamp: requestStartTime,
    });
  }
});

// Vite middleware & Static serving
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`LawLens 服务已启动: http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Server start error:", err);
});
