import type { Container } from '../container.js';
import { VideoService } from './videos.js';

/** Academy worker jobs; every step is conditional, so several replicas are safe. */
export function startAcademyJobs(ct: Container, intervalMs = 15_000): () => void {
  const videos = new VideoService(ct);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void videos
      .pollProcessing()
      .catch((err: unknown) => ct.logger.error({ err }, 'academy job failed'))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  return () => clearInterval(timer);
}
