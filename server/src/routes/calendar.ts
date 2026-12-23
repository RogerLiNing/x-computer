/**
 * 日历事件路由。日历应用请求 /api/calendar/events；/api/calendar 仍可列出事件。
 */

import { Router, type Request, type Response } from 'express';
import type { AppDatabase } from '../db/database.js';

export function createCalendarRouter(db: AppDatabase): Router {
  const router = Router();

  const listEvents = async (req: Request, res: Response) => {
    const userId = req.userId;
    await db.ensureUser(userId);
    const year = req.query.year != null ? parseInt(req.query.year as string, 10) : undefined;
    const month = req.query.month != null ? parseInt(req.query.month as string, 10) : undefined;
    try {
      const events = await db.listCalendarEvents(userId, { year, month });
      res.json(events.map(mapEvent));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  const createEvent = async (req: Request, res: Response) => {
    const userId = req.userId;
    await db.ensureUser(userId);
    const { title, description, startTime, endTime, allDay, color } = req.body;
    if (!title || typeof title !== 'string' || title.trim() === '') {
      res.status(400).json({ error: 'title is required' });
      return;
    }
    if (startTime == null || typeof startTime !== 'number') {
      res.status(400).json({ error: 'startTime (number, Unix ms) is required' });
      return;
    }
    try {
      const event = await db.createCalendarEvent({
        userId,
        title: title.trim(),
        description: description?.trim() || null,
        startTime,
        endTime: endTime ?? null,
        allDay: !!allDay,
        color,
      });
      res.status(201).json(mapEvent(event));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  const readEvent = async (req: Request, res: Response) => {
    const userId = req.userId;
    const eventId = String(req.params.id ?? '');
    try {
      const event = await db.getCalendarEvent(eventId, userId);
      if (!event) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }
      res.json(mapEvent(event));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  const updateEvent = async (req: Request, res: Response) => {
    const userId = req.userId;
    const eventId = String(req.params.id ?? '');
    const { title, description, startTime, endTime, allDay, color } = req.body;
    try {
      const existing = await db.getCalendarEvent(eventId, userId);
      if (!existing) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }
      const updated = await db.updateCalendarEvent(eventId, userId, {
        title: title?.trim(),
        description: description === undefined ? undefined : (description?.trim() ?? null),
        startTime,
        endTime,
        allDay,
        color,
      });
      res.json(mapEvent(updated!));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  const deleteEvent = async (req: Request, res: Response) => {
    const userId = req.userId;
    const eventId = String(req.params.id ?? '');
    try {
      const existing = await db.getCalendarEvent(eventId, userId);
      if (!existing) {
        res.status(404).json({ error: 'Event not found' });
        return;
      }
      await db.deleteCalendarEvent(eventId, userId);
      res.status(204).send();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  router.get('/events', listEvents);
  router.post('/events', createEvent);
  router.get('/events/:id', readEvent);
  router.put('/events/:id', updateEvent);
  router.delete('/events/:id', deleteEvent);

  router.get('/', listEvents);
  router.post('/', createEvent);
  router.get('/:id', readEvent);
  router.put('/:id', updateEvent);
  router.delete('/:id', deleteEvent);

  return router;
}

function mapEvent(e: {
  id: string; user_id: string; title: string; description: string | null;
  start_time: number; end_time: number | null; all_day: number; color: string;
  created_at: string; updated_at: string;
}) {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    startTime: e.start_time,
    endTime: e.end_time,
    allDay: !!e.all_day,
    color: e.color,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
  };
}
