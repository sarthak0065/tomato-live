import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Bot, Send, User, Loader2 } from 'lucide-react';
import { backend, errorMessage } from './api';
import type { SupportAnswer } from './api';
import { useWorkspace } from './workspace';
import {
  Panel,
  EmptyState,
  ErrorNotice,
  StatusBadge,
  inputClass,
  primaryButton,
  secondaryButton,
} from './ui';

type Exchange = {
  id: string;
  orderId: string;
  question: string;
  answer: SupportAnswer | null;
  error: string | null;
};

const suggestions = [
  'Where is my order?',
  'Why is my order delayed?',
  'When will my order arrive?',
  'What is my current order status?',
];

export default function SupportPage() {
  const { session, orders } = useWorkspace();
  const [selectedId, setSelectedId] = useState('');
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<Exchange[]>([]);
  const [busy, setBusy] = useState(false);
  const conversationRef = useRef<HTMLDivElement>(null);

  const selected = orders.find(
    order => order.id === selectedId
  ) ?? orders[0];

  const customer = session?.customers[0];

  useEffect(() => {
    const element = conversationRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [history, selected?.id]);

  async function ask(text: string) {
    const message = text.trim();

    if (!customer || !selected || busy ||
        !message || message.length > 1000) return;

    const id = crypto.randomUUID();
    const orderId = selected.id;

    setBusy(true);
    setQuestion('');

    setHistory(current => [
      ...current,
      {
        id,
        orderId,
        question: message,
        answer: null,
        error: null,
      },
    ].slice(-100));

    try {
      const answer = await backend.askSupport(
        customer, orderId, message
      );

      if (!answer || answer.order_id !== orderId ||
          typeof answer.answer !== 'string' ||
          !answer.answer.trim() ||
          !['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP',
            'DELIVERED', 'CANCELLED'].includes(answer.status) ||
          typeof answer.delay_reason !== 'string' ||
          (answer.eta_seconds !== null &&
            (typeof answer.eta_seconds !== 'number' ||
             !Number.isFinite(answer.eta_seconds) ||
             answer.eta_seconds < 0))) {
        throw new Error('Invalid support response.');
      }

      setHistory(current => current.map(item =>
        item.id === id ? { ...item, answer } : item
      ));
    } catch (cause) {
      setHistory(current => current.map(item =>
        item.id === id
          ? { ...item, error: errorMessage(cause) }
          : item
      ));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(question);
  }

  if (!customer || !selected) {
    return (
      <EmptyState
        title="No orders available"
        description="Initialize a demo session and create an order before using AI support."
      />
    );
  }

  const messages = history.filter(
    item => item.orderId === selected.id
  );

  return (
    <div className="space-y-6">
      <Panel
        title="AI customer support"
        description="Ask questions about your order using live backend data."
      >
        <label htmlFor="support-order"
          className="mb-2 block text-sm font-medium">
          Select order
        </label>

        <select
          id="support-order"
          className={inputClass}
          value={selected.id}
          disabled={busy}
          onChange={event => {
            setSelectedId(event.target.value);
            setQuestion('');
          }}
        >
          {orders.map(order => (
            <option key={order.id} value={order.id}>
              {order.id.slice(0, 8)} - {order.status}
            </option>
          ))}
        </select>

        <div className="mt-4 flex flex-wrap gap-2">
          {suggestions.map(text => (
            <button
              key={text}
              className={secondaryButton}
              disabled={busy}
              onClick={() => void ask(text)}
            >
              {text}
            </button>
          ))}
        </div>
      </Panel>

      <Panel title="Conversation">
        <div
          ref={conversationRef}
          aria-live="polite"
          className="min-h-64 max-h-[560px] space-y-5 overflow-y-auto p-1"
        >
          {messages.length === 0 && (
            <div className="py-12 text-center">
              <Bot size={36}
                className="mx-auto mb-3 text-red-500" />
              <p className="font-semibold">
                How can we help with your order?
              </p>
              <p className="mt-2 text-sm text-slate-500">
                Choose a suggested question or write your own.
              </p>
            </div>
          )}

          {messages.map(item => (
            <div key={item.id} className="space-y-4">
              <div className="flex justify-end gap-3">
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-slate-900 px-4 py-3 text-sm text-white">
                  {item.question}
                </div>
                <User size={20}
                  className="mt-2 shrink-0 text-slate-500" />
              </div>

              <div className="flex items-start gap-3">
                <Bot size={24}
                  className="mt-2 shrink-0 text-red-600" />

                <div className="min-w-0 flex-1 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  {item.error ? (
                    <ErrorNotice message={item.error} />
                  ) : item.answer ? (
                    <>
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                        {item.answer.answer}
                      </p>

                      <div className="mt-4 flex flex-wrap gap-2">
                        <StatusBadge status={item.answer.status} />
                      </div>

                      <div className="mt-3 space-y-1 text-xs text-slate-600">
                        <p>
                          Delay reason: {
                            item.answer.delay_reason
                              .replaceAll('_', ' ')
                              .toLowerCase()
                          }
                        </p>
                        <p>
                          {item.answer.status === 'PICKED_UP'
                            ? 'Estimated delivery'
                            : ['DELIVERED', 'CANCELLED'].includes(item.answer.status)
                              ? 'Delivery outcome'
                              : 'Estimated restaurant pickup'}: {
                            item.answer.status === 'DELIVERED'
                              ? 'Delivered'
                              : item.answer.status === 'CANCELLED'
                                ? 'Cancelled'
                                : item.answer.eta_seconds === null
                                ? 'Unavailable'
                                : `${Math.ceil(item.answer.eta_seconds / 60)} min`
                          }
                        </p>
                      </div>

                      <p className="mt-3 text-xs text-slate-500">
                        Based on backend order data at response time.
                      </p>
                    </>
                  ) : (
                    <div className="flex items-center gap-2 text-sm text-slate-500">
                      <Loader2 size={16}
                        className="animate-spin" />
                      Checking your order...
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={submit}
          className="mt-5 border-t border-slate-200 pt-4">
          <label htmlFor="support-question"
            className="sr-only">
            Your question
          </label>

          <textarea
            id="support-question"
            className={inputClass}
            rows={3}
            maxLength={1000}
            value={question}
            disabled={busy}
            placeholder="Ask about your order..."
            onChange={event => setQuestion(event.target.value)}
          />

          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              {question.length}/1000
            </span>

            <button
              type="submit"
              className={primaryButton}
              disabled={busy || !question.trim()}
            >
              <Send size={16} />
              {busy ? 'Checking...' : 'Send question'}
            </button>
          </div>
        </form>
      </Panel>

      <p className="text-xs leading-relaxed text-slate-500">
        AI support uses authorized order information.
        Arrival estimates are approximate.
        Responses may become outdated as the order progresses.
      </p>
    </div>
  );
}
