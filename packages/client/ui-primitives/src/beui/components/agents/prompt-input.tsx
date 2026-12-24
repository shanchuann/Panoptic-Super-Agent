/** BeUI prompt-input frame and actions. PCS supplies its Lexical editor and command slots. */
import { ArrowUp, Square } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { EASE_OUT, SPRING_SWAP } from '../../lib/ease.ts'
import { cn } from '../../lib/utils.ts'

/** The ref stays on the resizable drop target. */
export const PromptInput = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'>>(
  function PromptInput({ className, ...props }, ref) {
    return <div ref={ref} data-beui-prompt-input='' className={cn('relative w-full rounded-3xl border border-border/80 bg-background p-2 transition-colors focus-within:border-foreground/25', className)} {...props} />
  },
)

/**
 * Swap send and stop within the same keyboard target.
 * @param props - Current action state.
 * @returns The animated glyph and progress ring.
 */
export function PromptActionIcon({ loading }: { loading: boolean }) {
  const reduce = useReducedMotion()
  return <>
    <AnimatePresence initial={false} mode='popLayout'>
      <motion.span
        key={loading ? 'stop' : 'send'}
        // A little blur melts the arrow into the square, so the swap
        // reads as one icon changing rather than two crossing.
        initial={reduce ? { opacity: 1 } : { opacity: 0, y: 3, scale: 0.8, filter: 'blur(2px)' }}
        animate={{ opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3, scale: 0.8, filter: 'blur(2px)' }}
        transition={reduce ? { duration: 0 } : SPRING_SWAP}
        className='grid place-items-center'
      >
        {loading ? (
          <Square className='size-3 fill-current' />
        ) : (
          <ArrowUp className='size-4' />
        )}
      </motion.span>
    </AnimatePresence>
    <AnimatePresence>
      {loading ? (
        <motion.svg
          key='working'
          aria-hidden='true'
          viewBox='0 0 40 40'
          initial={{ opacity: 0, scale: reduce ? 1 : 0.9 }}
          animate={{ opacity: 1, scale: 1, rotate: reduce ? 0 : 360 }}
          exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE_OUT } }}
          transition={{
            opacity: { duration: 0.2, ease: EASE_OUT },
            scale: { duration: 0.2, ease: EASE_OUT },
            rotate: { duration: 1, ease: 'linear', repeat: Number.POSITIVE_INFINITY },
          }}
          className='pointer-events-none absolute -inset-1 size-10 text-primary'
        >
          <circle cx='20' cy='20' r='19' fill='none' stroke='currentColor' strokeOpacity={0.15} strokeWidth='1.5' />
          <circle
            cx='20'
            cy='20'
            r='19'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.5'
            strokeLinecap='round'
            strokeDasharray='30 90'
          />
        </motion.svg>
      ) : null}
    </AnimatePresence>
  </>
}
