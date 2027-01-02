import { useState } from 'react';
import { Seg } from './fields';
import type { AiControl } from './useAi';

function Setup({ name, text }: { name: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ai-setup">
      <div className="lbl">
        {name}
        <button
          className="btn small"
          aria-label={`Copy for ${name}`}
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{text}</pre>
    </div>
  );
}

/** Turning AI control on and off, setting up an AI app, and what it has done. */
export function AiDialog({ ai, onClose }: { ai: AiControl; onClose(): void }) {
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="ai-title" onKeyDown={(e) => e.key === 'Escape' && onClose()} onClick={(e) => e.stopPropagation()}>
        <div className="ai-head">
          <span id="ai-title" className="strong">
            AI control
          </span>
          <Seg
            label="AI control"
            value={ai.on ? 'on' : 'off'}
            options={[
              ['off', 'Off'],
              ['on', 'On'],
            ]}
            onChange={(v) => ai.turn(v === 'on')}
          />
        </div>
        <p>While on, an AI app on this computer can see this job, draw in it and build in 3D. Stock size and cut depths follow the drawing. Speeds, feeds, safe Z, files and G-code stay with you.</p>
        {ai.program && (
          <>
            <Setup name="Claude Desktop: Settings, Developer, Edit Config" text={JSON.stringify({ mcpServers: { billdcam: { command: ai.program, args: ['--mcp'] } } }, null, 2)} />
            <Setup name="Claude Code" text={`claude mcp add billdcam -- "${ai.program}" --mcp`} />
          </>
        )}
        {ai.log.length > 0 && (
          <div className="ai-setup">
            <div className="lbl">Activity</div>
            <ul className="ai-log" aria-label="AI activity">
              {ai.log.map((a) => (
                <li key={a.n}>
                  <span className="when">{a.at.toLocaleTimeString()}</span>
                  <span className={a.refused ? 'refused' : undefined}>
                    {a.text}
                    {a.cutting.map((c) => (
                      <div key={c} className="cutting">
                        {c}
                      </div>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="modal-foot">
          <button className="btn pri" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
