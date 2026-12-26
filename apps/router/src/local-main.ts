import { startLocalRouter } from './local.js';

const { PORT, API_URL, HUB_A_URL, HUB_B_URL, EDGE_KEY } = process.env;
const router = await startLocalRouter(Number(PORT ?? 8787), {
  API_URL: API_URL ?? 'http://localhost:8080',
  HUB_A_URL: HUB_A_URL ?? 'http://localhost:8081',
  HUB_B_URL: HUB_B_URL ?? 'http://localhost:8082',
  EDGE_KEY,
});
console.log(`router listening on ${router.port}`);
