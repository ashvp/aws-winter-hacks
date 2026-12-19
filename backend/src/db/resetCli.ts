import { resetAndSeed } from './migrate.js';
import { closeDb } from './pgClient.js';

resetAndSeed()
  .then(() => {
    console.log('Database reset and re-seeded successfully.');
  })
  .catch((err) => {
    console.error('Failed to reset database:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
