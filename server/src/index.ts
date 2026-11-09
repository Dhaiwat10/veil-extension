// Worker entry: wires Cloudflare bindings to the request handler.

export { DailyCounter } from './limits';

export default {
  async fetch(): Promise<Response> {
    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies ExportedHandler;
