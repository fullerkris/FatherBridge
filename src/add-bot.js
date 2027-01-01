import { addBot } from './config.js';

try {
  const path = addBot(process.argv[2]);
  console.log(`Created ${path}\nAdd test origins to allowedOrigins. A webhook is optional. Keep this file private.`);
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'Bot file already exists; nothing overwritten.' : error.message);
  process.exitCode = 1;
}
