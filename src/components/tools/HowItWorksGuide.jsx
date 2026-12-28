import { useId, useState } from 'react';
import { ChevronUp, CircleHelp, Upload, SlidersHorizontal, LineChart } from 'lucide-react';

// Inline "distilled manual" above the forecasting tool. Open on every visit;
// "Hide guide" collapses it to a small "How it works" button that reopens it.
const STEPS = [
  { icon: Upload, title: 'Add your data', body: 'Drop in a CSV of daily spend and conversions. The more the better.' },
  { icon: SlidersHorizontal, title: 'Set your plan', body: 'Pick a horizon and channel, then a budget or goal. Avoid overcomplicating it!' },
  { icon: LineChart, title: 'Read the forecast', body: 'See conservative, expected and stretch, then export the model.' },
];

export default function HowItWorksGuide({
  name = 'From CSV to forecast in 3 steps',
  tagline = '', // optional second line; empty means none (the page header already carries the tagline)
  steps = STEPS,
}) {
  const [open, setOpen] = useState(true);
  const panelId = useId();
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2';

  return (
    <section aria-label="How it works" className="mb-6 rounded-xl border border-gray-200 bg-white px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-base font-semibold text-gray-900">{name}</p>
          {tagline && <p className="mt-0.5 text-sm text-gray-600">{tagline}</p>}
        </div>
        {open ? (
          <button type="button" onClick={() => setOpen(false)} aria-expanded="true" aria-controls={panelId}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 ${focusRing}`}>
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> Hide guide
          </button>
        ) : (
          <button type="button" onClick={() => setOpen(true)} aria-expanded="false" aria-controls={panelId}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 ${focusRing}`}>
            <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" /> How it works
          </button>
        )}
      </div>

      {/* grid-rows 1fr to 0fr animates the height without measuring; no motion when the user asks for less */}
      <div id={panelId} className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`} inert={!open}>
        <div className="overflow-hidden">
          <ol className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {steps.map(({ icon: Icon, title, body }, i) => (
              <li key={title} className="flex gap-3 rounded-lg border border-gray-100 bg-gray-50 px-3.5 py-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white" aria-hidden="true">{i + 1}</span>
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Icon className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />{title}</p>
                  <p className="mt-0.5 text-pretty text-xs leading-snug text-gray-600">{body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
