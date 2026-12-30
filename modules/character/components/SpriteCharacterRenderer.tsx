'use client';
/* oxlint-disable next/no-img-element -- Registered desktop PNG sprites use Vite URLs. */
import { useState, type CSSProperties } from 'react';
import { CHARACTER_PORTRAIT_PRELOADS } from '../core/presentation/asset-registry';
import { resolveCharacterPresentationFrame } from '../core/presentation/render-model';
import type { CharacterRenderModel } from '../core/presentation/render-model';
import type { CharacterRendererComponent } from './CharacterRenderer';

const motionStyle = (model: CharacterRenderModel): CSSProperties => ({
  '--motion-duration': `${model.motion.durationMs}ms`, '--motion-lift': `${model.motion.liftPx}px`,
  '--motion-lean': `${model.motion.leanDeg}deg`, '--motion-scale': model.motion.peakScale,
} as CSSProperties);

/** Visual history never changes semantic state and owns no semantic timer. */
export const SpriteCharacterRenderer: CharacterRendererComponent = ({ snapshot, model, variant }) => {
  const [storedFrame, setFrame] = useState(() => resolveCharacterPresentationFrame(null, model));
  let frame = storedFrame;
  if (frame.current.visualIdentity !== model.visualIdentity) {
    frame = resolveCharacterPresentationFrame(frame, model);
    setFrame(frame);
  }
  const transition = frame.transition;
  return <>
    {CHARACTER_PORTRAIT_PRELOADS.map(asset => <link key={asset.key} rel="preload" as="image" href={asset.url} />)}
    <span className={`character-motion-stage character-motion-stage--${variant}`} aria-hidden="true"
      data-character-asset={model.assetKey} data-motion-preset={model.motionPreset}
      data-ambient-mode={model.ambientMode} data-motion-transition={frame.revision}
      data-reduced-motion={model.reducedMotion ? 'true' : 'false'} data-motion-mode={model.motionMode}
      data-interaction-state={model.interactionState} data-attention-level={model.attentionLevel}
      data-time-context={model.timeContext} data-thinking-stage={model.thinkingStage} data-startup-active={model.startupActive}
      data-conversation-phase={model.conversationPhase} data-semantic-state={model.semanticState}
      data-empathy-active={model.empathyActive} data-empathy-fallback={model.empathyAssetFallback}
      data-interaction-sequence={model.interactionSequence}
      data-waking={transition.waking ? 'true' : 'false'}
      style={{ '--character-fade-duration': `${transition.durationMs}ms` } as CSSProperties}>
      {model.ambientAsset && <img className={`character-ambient character-ambient--${model.ambientMode}`}
        src={model.ambientAsset.url} width={model.ambientAsset.width} height={model.ambientAsset.height} alt="" draggable={false} />}
      {frame.previous && <span key={`out:${frame.revision}`} className="character-motion-layer character-motion-layer--outgoing">
        <img className="character-outgoing-sprite" src={frame.previous.asset.url}
          width={frame.previous.asset.width} height={frame.previous.asset.height} alt="" draggable={false}
          style={frame.previous.state === 'sleepy' ? { opacity: .72, filter: 'saturate(.7)' } : undefined}
          data-outgoing-asset={frame.previous.assetKey} />
      </span>}
      <span key={`in:${frame.revision}`} className={`character-motion-layer character-motion-layer--current${frame.previous ? ' character-motion-layer--entering' : ''}`}>
        <span className="character-attention">
          <span className={transition.waking ? 'character-wake' : 'character-wake character-wake--inactive'}>
            <span className="character-click-response">
              <span className={`character-motion ${model.motion.cssClass}`} key={model.motionIdentity} style={motionStyle(model)}>
                <img className={`character-sprite character-sprite--${variant} character-sprite--${model.state}`}
                  src={model.asset.url} width={model.asset.width} height={model.asset.height} alt="" draggable={false}
                  data-character-state={model.state} data-character-mood={model.mood} data-character-previous-mood={model.previousMood}
                  data-character-transition-from={'transition' in snapshot ? snapshot.transition?.previousState : undefined}
                  data-character-transition-to={'transition' in snapshot ? snapshot.transition?.currentState : undefined}
                  data-character-transition-time={'transition' in snapshot ? snapshot.transition?.startedAt : undefined}
                  data-character-remaining-duration={model.remainingDuration} />
              </span>
            </span>
          </span>
        </span>
      </span>
    </span>
  </>;
};
