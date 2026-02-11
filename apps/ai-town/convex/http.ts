import { httpRouter } from 'convex/server';
import { handleReplicateWebhook } from './music';
import { handleBridgeIngest } from './bridge/ingest';

const http = httpRouter();
http.route({
  path: '/replicate_webhook',
  method: 'POST',
  handler: handleReplicateWebhook,
});
http.route({
  path: '/bridge/events',
  method: 'POST',
  handler: handleBridgeIngest,
});
export default http;
