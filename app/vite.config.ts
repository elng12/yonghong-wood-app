import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** 仅用于电脑浏览器本地开发测试（vite dev），透传外部 AI 接口绕过浏览器 CORS；不影响 APK 正式打包 */
function devAiProxyPlugin(): Plugin {
  return {
    name: 'dev-ai-proxy',
    configureServer(server) {
      server.middlewares.use('/__dev_proxy', async (req, res) => {
        try {
          const parsed = new URL(req.url || '', 'http://localhost');
          const target = parsed.searchParams.get('target') || '';
          if (!/^https:\/\/.+/.test(target)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Invalid target URL' }));
            return;
          }

          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          const rawBody = Buffer.concat(chunks);

          const headers: Record<string, string> = {};
          if (req.headers['content-type']) {
            headers['content-type'] = String(req.headers['content-type']);
          }
          if (req.headers['authorization']) {
            headers['authorization'] = String(req.headers['authorization']);
          }

          const upstream = await fetch(target, {
            method: req.method || 'POST',
            headers,
            body: rawBody.length > 0 ? rawBody : undefined,
          });

          res.statusCode = upstream.status;
          const ct = upstream.headers.get('content-type');
          if (ct) res.setHeader('content-type', ct);
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : '本地开发代理请求失败',
            })
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devAiProxyPlugin()],
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  build: {
    outDir: 'dist',
  },
});
