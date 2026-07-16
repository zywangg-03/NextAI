import dotenv from "dotenv";
import { ProxyAgent, setGlobalDispatcher } from "undici";

dotenv.config();

// If a proxy is configured, route all outbound fetch calls (OpenAI + Anthropic
// SDKs both use Node's global fetch) through it. Needed when api.openai.com
// is unreachable directly but reachable via a local HTTP proxy (e.g. Clash,
// V2rayN) — set HTTPS_PROXY to that proxy's HTTP endpoint, e.g. http://127.0.0.1:7890
const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
if (proxyUrl) {
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  console.log(`Routing outbound API requests through proxy: ${proxyUrl}`);
}

const requiredEnvVars = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"];
const missing = requiredEnvVars.filter((key) => !process.env[key]);

if (missing.length > 0) {
  console.error(`Missing required environment variables: ${missing.join(", ")}`);
  console.error("Copy .env.example to .env and fill them in before starting the server.");
  process.exit(1);
}
