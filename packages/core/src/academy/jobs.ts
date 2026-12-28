import type { Container } from '../container.js';
import { NotificationService } from '../notifications/notifications.js';
import { ClassService } from './classes.js';
import { VideoService } from './videos.js';

export function registerAcademyConsumers(ct: Container): void {
  const notes = new NotificationService(ct);
  ct.consumer.register({
    name: 'academy-class-start',
    matches: ['academy.class.started'],
    async handle(event) {
      const s = await ct.c.courseSessions.findOne({ _id: event.aggregate.id });
      if (!s) return;
      const students = (await ct.c.enrollments.find({ courseId: s.courseId, state: 'active' }).toArray()).map((e) => e.principalId);
      await notes.notify({ principalIds: students, category: 'schedule', title: `کلاس «${s.title}» شروع شد`, body: '', link: `/academy/sessions/${s._id}`, inSiteOnly: true, dedupeKey: `academy.class.started:${s._id}` });
    },
  });
}

/** Academy worker jobs; every step is conditional, so several replicas are safe. */
export function startAcademyJobs(ct: Container, intervalMs = 15_000): () => void {
  const videos = new VideoService(ct);
  const classes = new ClassService(ct);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void Promise.allSettled([videos.pollProcessing(), videos.sweepAbandoned(), classes.sweep()]).then((rs) => {
      for (const r of rs) if (r.status === 'rejected') ct.logger.error({ err: r.reason as unknown }, 'academy job failed');
      running = false;
    });
  }, intervalMs);
  return () => clearInterval(timer);
}
