import { app } from './server/app.ts';

const PORT = Number(process.env.PORT) || 3000;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Natton Digital full-stack server running on http://0.0.0.0:${PORT}`);
});

server.requestTimeout = 150000;
server.headersTimeout = 155000;

export default app;
