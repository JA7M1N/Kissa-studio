import { config } from "dotenv";
// Tests load .env.test (committed, no secrets) then .env.test.local (ignored).
config({ path: ".env.test.local", quiet: true });
config({ path: ".env.test", quiet: true });
