/* global process, describe, it, expect */

const mcpProxyTarget = 'http://127.0.0.1:3030';

process.env.WORKLOG_MCP_PROXY_TARGET = mcpProxyTarget;

const { default: viteConfig } = await import('../vite.config.js');

describe('Vite development server configuration', () => {
  it('uses the fixed port and refuses to fall back to another port', () => {
    expect(viteConfig.server).toMatchObject({
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    });
  });

  it('keeps the MCP proxy configuration present', () => {
    expect(viteConfig.server.proxy['/mcp']).toMatchObject({
      target: mcpProxyTarget,
      changeOrigin: true,
    });
  });

  it('proxies browser API requests to the backend with its accepted origin', () => {
    const apiProxy = viteConfig.server.proxy['/api'];

    expect(apiProxy).toMatchObject({
      target: mcpProxyTarget,
      changeOrigin: true,
    });

    const headers = {};
    apiProxy.configure({
      on(event, handler) {
        expect(event).toBe('proxyReq');
        handler({
          setHeader(name, value) {
            headers[name] = value;
          },
        });
      },
    });

    expect(headers.origin).toBe(mcpProxyTarget);
  });
});
