import "@typespec/http";
import "@typespec/openapi3";

import "./models/common.tsp";
import "./models/auth.tsp";
import "./models/users.tsp";
import "./models/providers.tsp";
import "./models/connections.tsp";
import "./models/accounts.tsp";
import "./models/identities.tsp";
import "./models/alarms.tsp";
import "./models/transactions.tsp";
import "./models/cards.tsp";
import "./models/direct-debits.tsp";
import "./models/standing-orders.tsp";
import "./models/sync.tsp";
import "./models/events.tsp";
import "./models/dashboard.tsp";
import "./models/settings.tsp";
import "./models/recurrence-profiles.tsp";
import "./models/notifiers.tsp";
import "./models/notification-deliveries.tsp";
import "./models/admin.tsp";
import "./models/email-settings.tsp";
import "./models/session-settings.tsp";
import "./models/email-webhooks.tsp";
import "./models/user-preferences.tsp";

import "./routes/health.tsp";
import "./routes/auth.tsp";
import "./routes/users.tsp";
import "./routes/providers.tsp";
import "./routes/connections.tsp";
import "./routes/accounts.tsp";
import "./routes/identities.tsp";
import "./routes/alarms.tsp";
import "./routes/transactions.tsp";
import "./routes/cards.tsp";
import "./routes/direct-debits.tsp";
import "./routes/standing-orders.tsp";
import "./routes/sync.tsp";
import "./routes/events.tsp";
import "./routes/dashboard.tsp";
import "./routes/settings.tsp";
import "./routes/recurrence-profiles.tsp";
import "./routes/notifiers.tsp";
import "./routes/notification-deliveries.tsp";
import "./routes/admin.tsp";
import "./routes/email-settings.tsp";
import "./routes/session-settings.tsp";
import "./routes/email-webhooks.tsp";
import "./routes/user-preferences.tsp";

using TypeSpec.Http;

@service(#{ title: "Manifold API" })
namespace Manifold;
