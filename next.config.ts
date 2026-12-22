import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return [
      { source: "/mcp", destination: "/api/mcp" },
      { source: "/.well-known/agent-card.json", destination: "/api/agent-card" },
      { source: "/.well-known/agent.json", destination: "/api/agent-card" },
      { source: "/agent.json", destination: "/api/agent-card" },
      { source: "/.well-known/a2a/agent-card.json", destination: "/api/agent-card" },
    ];
  },
};
export default nextConfig;
