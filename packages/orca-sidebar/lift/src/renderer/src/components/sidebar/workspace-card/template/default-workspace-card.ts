// Lifted from: orca src/renderer/src/components/sidebar/workspace-card/template/default-workspace-card.ts @ v1.4.310 (7c936cc5dd3f)
// Mode: verbatim
// Modifications: none
import {
  cardTemplateSchema,
  type CardTemplate
} from '../../../../../../shared/workspace-cards/card-template-schema'
import defaultCardJson from './default-workspace-card.json'

/** Today's card, as the built-in card template. */
export const DEFAULT_WORKSPACE_CARD_TEMPLATE: CardTemplate =
  cardTemplateSchema.parse(defaultCardJson)
