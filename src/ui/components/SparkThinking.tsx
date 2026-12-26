import sparkMark from '../../../assets/brand/spark-mark-64.png';

export type ThinkingState = 'active' | 'done' | 'failed' | 'stopped';

/**
 * SPARK's own S mark with a calm orange glow while work is happening.
 * `active` animates; `done` holds briefly then fades out; `failed` and `stopped` are still and honest.
 * The title is always supplied by the caller from a real event.
 */
export default function SparkThinking({ title, state = 'active', size = 18 }: { title?: string; state?: ThinkingState; size?: number }) {
  return (
    <span className={`spark-think is-${state}`} role="status" aria-live="polite" style={{ ['--st-size' as any]: `${size}px` }}>
      <span className="spark-think-mark" aria-hidden="true">
        <img src={sparkMark} alt="" draggable={false} />
      </span>
      {title ? <span className="spark-think-title" key={title}>{title}</span> : <span className="sr-only">Spark is responding</span>}
    </span>
  );
}
