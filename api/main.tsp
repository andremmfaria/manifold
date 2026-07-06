import "@typespec/http";
import "@typespec/rest";
import "@typespec/openapi3";

import "./models/common.tsp";
import "./models/entities.tsp";
import "./routes/auth.tsp";
import "./routes/me.tsp";
import "./routes/accounts.tsp";
import "./routes/transactions.tsp";
import "./routes/connections.tsp";
import "./routes/settings.tsp";

using Http;

/**
 * Manifold v0 API — walking-skeleton scope only (system-design.md §2, §5).
 * Every wire type here is the sole source of truth for request/response
 * shapes; backend and frontend generate off this contract, never hand-write
 * their own request/response interfaces.
 */
@service(#{ title: "Manifold API" })
@server("/api", "Manifold API server")
namespace Manifold;
