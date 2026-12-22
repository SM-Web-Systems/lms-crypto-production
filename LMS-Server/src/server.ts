import dotenv from 'dotenv';
dotenv.config();

import app from './app.js';
import { db, close } from './config/database.js';
import logger from './utils/logger.js';
import { ammaKeyConfigWarnings } from './services/ammaKeyConfig.js';
import { startPushWorker, stopPushWorker } from './services/pushDeliveryService.js';
import { startWebPushWorker, stopWebPushWorker } from './services/webPushService.js';
import { startScheduler, stopScheduler } from './services/rewards/rewardScheduler.js';
import { startEmailRetryWorker, stopEmailRetryWorker } from './services/emailRetryWorker.js';
import { startNftTtlKeeper, stopNftTtlKeeper } from './services/nftTtlKeeper.js';
import { processExpiredDeletions } from './services/deletionService.js';
import { runWhenWriterHoldReleased } from './services/writerHold.js';
import { startRewardReconciliation } from './services/rewards/rewardReconciliationService.js';
import { startPayoutSettler } from './services/rewards/rewardPayoutService.js';
import { startBackingDepositWatcher } from './services/rewards/backingDepositWatcher.js';
import { startAmmaActivationWorker } from './services/ammaActivationService.js';
import { startSupportSlaWorker, stopSupportSlaWorker } from './services/supportSlaWorker.js';
import { startGitHubCourseImportWorker, stopGitHubCourseImportWorker } from './services/githubCourseImportJobs.js';
import { startCrmOutboxWorker, stopCrmOutboxWorker } from './services/crmOutboxWorker.js';
import { startYouTubeDeliveryWorker, stopYouTubeDeliveryWorker } from './services/courseYouTubeDelivery.js';

const PORT = process.env.PORT || 3001;

let deletionSchedulerInterval: ReturnType<typeof setInterval> | null = null;
const DELETION_SCHEDULER_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

function startDeletionScheduler() {
  // Run once on startup, then every 24 hours
  try {
    const count = processExpiredDeletions();
    if (count > 0) logger.info({ count }, 'Deletion scheduler: finalized expired accounts on startup');
  } catch (err) {
    logger.error({ err }, 'Deletion scheduler startup run failed');
  }
  deletionSchedulerInterval = setInterval(() => {
    try {
      const count = processExpiredDeletions();
      if (count > 0) logger.info({ count }, 'Deletion scheduler: finalized expired accounts');
    } catch (err) {
      logger.error({ err }, 'Deletion scheduler run failed');
    }
  }, DELETION_SCHEDULER_INTERVAL_MS);
}

function stopDeletionScheduler() {
  if (deletionSchedulerInterval) {
    clearInterval(deletionSchedulerInterval);
    deletionSchedulerInterval = null;
  }
}

function startServer() {
  try {
    // Test database connection
    db.prepare('SELECT 1').get();
    logger.info('Database connected successfully');

    if (!process.env.AMMA_WALLET_URL) {
      logger.warn('AMMA_WALLET_URL not set — wallet provisioning will use localhost fallback (not suitable for production)');
    }
    if (!process.env.AMMA_WALLET_API_KEY && process.env.NODE_ENV === 'production') {
      logger.warn('AMMA_WALLET_API_KEY not set in production — wallet creation will be blocked by Turnstile CAPTCHA');
    }
    for (const warning of ammaKeyConfigWarnings(process.env)) logger.warn({ event: 'amma_key_config' }, warning);

    app.listen(PORT, () => {
      logger.info({ port: PORT }, `Server is running on http://localhost:${PORT}`);
      logger.info({ port: PORT }, `API base URL: http://localhost:${PORT}/api/v1`);
      logger.info({ env: process.env.NODE_ENV || 'development' }, `Environment: ${process.env.NODE_ENV || 'development'}`);

      // Held releases start no worker until the writer hold is released (AUTH-14)
      runWhenWriterHoldReleased(() => {
        // Start reward scheduler for outbox processing + auto-expiry
        startScheduler();
        // Start email retry worker for durable delivery (FIND-027-02)
        startEmailRetryWorker();
        startPushWorker();
        startWebPushWorker();
        // Start deletion finalization scheduler — runs daily (24h interval)
        startDeletionScheduler();
        startRewardReconciliation();
        // Settles reward payouts left on "Sending" past their time bound (F38); never sends a payment
        startPayoutSettler();
        startBackingDepositWatcher();
        startAmmaActivationWorker();
        startSupportSlaWorker();
        startGitHubCourseImportWorker();
        // Sends help desk tickets and public contact messages to the CRM (off unless CRM_SYNC_ENABLED=true)
        startCrmOutboxWorker();
        startYouTubeDeliveryWorker();
        // Keeps the certificate NFT contract from archiving (off unless NFT_TTL_KEEPER_ENABLED=true)
        startNftTtlKeeper();
      });
    });
  } catch (error) {
    logger.error({ err: error }, 'Failed to start server');
    process.exit(1);
  }
}

// Catch unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error({ err: reason, promise }, 'Unhandled rejection');
});

process.on('uncaughtException', (error) => {
  logger.error({ err: error }, 'Uncaught exception');
  close();
  process.exit(1);
});

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down gracefully...');
  stopScheduler();
  stopEmailRetryWorker();
  stopNftTtlKeeper();
  stopDeletionScheduler();
  stopSupportSlaWorker();
  await stopGitHubCourseImportWorker();
  stopCrmOutboxWorker();
  await stopYouTubeDeliveryWorker();
  await stopPushWorker();
  await stopWebPushWorker();
  close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('Shutting down gracefully...');
  stopScheduler();
  stopEmailRetryWorker();
  stopNftTtlKeeper();
  stopDeletionScheduler();
  stopSupportSlaWorker();
  await stopGitHubCourseImportWorker();
  stopCrmOutboxWorker();
  await stopYouTubeDeliveryWorker();
  await stopPushWorker();
  await stopWebPushWorker();
  close();
  process.exit(0);
});

startServer();
