/// <reference types="vite/client" />

// Narrow the Vite env vars we actually read.  Anything else added to
// `.env` won't typecheck at the point of use until it's also listed
// here, which is the desired behaviour — silent typos in env var
// names are a debugging timesink.
interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
