# Frontend foundation

Independent Vite + React + strict TypeScript application. Review is being
implemented as a persisted local workflow; the other destinations remain
placeholders. Review requests run only after an explicit action and use the
runtime-validated API boundary. Drafts and selections are held in app-session
memory, never browser storage.

```sh
npm ci --prefix frontend
npm run typecheck --prefix frontend
npm run lint --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
npm run dev --prefix frontend
```

The development server binds only to `127.0.0.1:43118` and proxies API requests
only when `MONEY_API_ORIGIN` is explicitly set to a loopback Python origin,
for example `MONEY_API_ORIGIN=http://127.0.0.1:8765 npm run dev --prefix frontend`.
It has no default API target. `dist/` is a local build output and production
does not require Node:

```sh
npm run build --prefix frontend
python3 -m money.server --web-root "$PWD/frontend/dist"
```

The Python default remains the legacy `web/` frontend; `--web-root` is opt-in.
Only `/`, generated `/assets/*` and same-origin API routes are served in that
mode. The browser suite builds first, then exercises an isolated fictional
database through both the Python production asset server and the Vite proxy:

```sh
npm run build --prefix frontend
npm run test:browser --prefix frontend
```

The browser and unit tests use fictional data and do not read a user database,
actual model, or live API. Python contract fixtures use public methods and
temporary files in the system temp directory. `MONEY_API_ORIGIN` is server-side and is
not exposed in the client bundle. This project has its own package manifest and
lockfile and does not participate in the root npm project.

## Module boundaries

- `src/app/` owns route resolution and shell composition.
- `src/features/<workflow>/` owns each screen. Feature modules must not import
  from another feature; shared behavior belongs in `src/components/shared/` or
  `src/lib/`.
- `src/components/ui/` contains shadcn/ui primitives.
- `src/lib/api/` validates local route requests and responses. It makes no
  requests unless a caller explicitly invokes the client; writes are not
  retried automatically and uncertain results require reconciliation.
- `src/lib/state/` holds transient, source/identity-scoped workflow drafts and
  selections. It does not persist financial state in browser storage.
- `src/lib/money/` formats and parses safe integer CAD cents. Financial
  authority remains in the Python/SQLite backend.

Routes use native hash links. `#categorization` remains an alias for Review,
`#transaction-review` for Transactions, and `#merchant-review` for the
Developer tools destination.
