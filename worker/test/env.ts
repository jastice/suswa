// What `env` and `exports` of "cloudflare:workers" hold in the tests.
import type { Env as AppEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends AppEnv {}
    interface GlobalProps {
      mainModule: typeof import("../src/index");
    }
  }
}
