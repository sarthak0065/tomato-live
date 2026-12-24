import { useEffect, useState } from 'react';
import type { Actor } from './api';
import {
  streamTracking,
  TrackingHttpError,
  type TrackingEvent,
  type TrackingPayload,
} from './tracking';

type ConnectionState =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'idle'
  | 'failed';

export type ReceivedEvent = TrackingEvent & {
  receivedAt: number;
};

export function useLiveTracking(
  actor: Actor | undefined,
  orderId: string,
) {
  const [connection, setConnection] =
    useState<ConnectionState>('idle');
  const [snapshot, setSnapshot] =
    useState<TrackingPayload | null>(null);
  const [events, setEvents] =
    useState<ReceivedEvent[]>([]);
  const [error, setError] =
    useState<string | null>(null);
  const [lastReceivedAt, setLastReceivedAt] =
    useState<number | null>(null);

  const [lastLocationAt, setLastLocationAt] =
    useState<number | null>(null);

  useEffect(() => {
    setSnapshot(null);
    setEvents([]);
    setError(null);
    setLastReceivedAt(null);
    setLastLocationAt(null);

    if (!actor || !orderId) {
      setConnection('idle');
      return;
    }

    const controller = new AbortController();
    let cursor: string | undefined;
    let retryDelay = 1000;
    let retryTimer: number | undefined;
    let attemptController: AbortController | undefined;

    async function connect() {
      if (controller.signal.aborted || !actor) return;

      setConnection(cursor === undefined
        ? 'connecting'
        : 'reconnecting');

      const attempt = new AbortController();
      attemptController = attempt;

      const signal = AbortSignal.any([
        controller.signal,
        attempt.signal,
      ]);

      let watchdog = window.setTimeout(
        () => attempt.abort(),
        25000
      );

      function activity() {
        if (signal.aborted) return;

        window.clearTimeout(watchdog);
        watchdog = window.setTimeout(
          () => attempt.abort(),
          40000
        );
      }

      try {
        await streamTracking(
          actor,
          orderId,
          signal,
          event => {
            if (signal.aborted) return;

            cursor = event.sequence;
            retryDelay = 1000;

            const receivedAt = Date.now();

            setSnapshot(event.payload);
            setLastReceivedAt(receivedAt);

            if (
              event.payload.location === null ||
              event.payload.eta_seconds === null
            ) {
              setLastLocationAt(null);
            } else if (
              event.event_type === 'snapshot' ||
              event.event_type === 'location'
            ) {
              setLastLocationAt(receivedAt);
            }
            setConnection('live');
            setError(null);

            setEvents(current => {
              const previous = event.event_type === 'snapshot'
                ? []
                : current;

              return [
                { ...event, receivedAt },
                ...previous.filter(
                  item => item.sequence !== event.sequence
                ),
              ].slice(0, 100);
            });
          },
          cursor,
          activity
        );

        if (!controller.signal.aborted) {
          throw new Error('Tracking connection closed.');
        }
      } catch (cause) {
        if (controller.signal.aborted) return;

        setConnection('reconnecting');
        setError(cause instanceof Error
          ? cause.message
          : 'Tracking connection interrupted.');

        if (
          cause instanceof TrackingHttpError &&
          [400, 401, 403, 404].includes(cause.status)
        ) {
          setConnection('failed');
          return;
        }

        if (!(cause instanceof TrackingHttpError)) {
          cursor = undefined;
        }

        const delay =
          cause instanceof TrackingHttpError &&
          cause.status === 429
            ? cause.retryAfterMs
            : retryDelay;

        retryTimer = window.setTimeout(() => {
          void connect();
        }, delay);

        retryDelay = Math.min(retryDelay * 2, 15000);

      } finally {
        window.clearTimeout(watchdog);
      }
    }

    void connect();

    return () => {
      controller.abort();
      attemptController?.abort();

      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [actor, orderId]);

  return {
    connection,
    snapshot,
    events,
    error,
    lastReceivedAt,
    lastLocationAt,
  };
}
