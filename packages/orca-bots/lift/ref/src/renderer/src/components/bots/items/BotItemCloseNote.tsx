// Lifted from: orca src/renderer/src/components/bots/items/BotItemCloseNote.tsx @ v1.4.315 (6aa3a2aeef65)
// Mode: verbatim
// Modifications: none
import { useTranslate } from '@/i18n/use-translate'
import type { BotItem } from '../../../../../shared/bots/bot-items'

/** A done or canceled item's closing note, above its fields. */
export function BotItemCloseNote({ item }: { item: BotItem }): React.JSX.Element | null {
  const t = useTranslate()
  if (!item.closeNote) {
    return null
  }
  return (
    <p className="rounded-md bg-muted px-2.5 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {item.status === 'canceled'
        ? t('bots.items.view.canceledNote', 'Canceled:')
        : t('bots.items.view.doneNote', 'Done:')}{' '}
      <span className="text-foreground">{item.closeNote}</span>
    </p>
  )
}
