import type { SessionLabelColor } from "../../contracts/application/application-data";
import type { IntegrationIconName } from "../../contracts/integrations/icons";
import {
  BotIcon,
  BrowserIcon,
  CloudIcon,
  FlaskIcon,
  LakeIcon,
  LeafIcon,
  LightningIcon,
  RiverIcon,
  SparkleIcon,
  TerminalIcon,
  WaterIcon,
  WavesIcon,
} from "../components/ui/icons";

/** How each named icon looks. The colors are the ones session labels already use. */
export const integrationIcons = {
  lake: { label: "Lake", color: "azure", Glyph: LakeIcon },
  river: { label: "River", color: "teal", Glyph: RiverIcon },
  waves: { label: "Waves", color: "indigo", Glyph: WavesIcon },
  water: { label: "Water", color: "sky", Glyph: WaterIcon },
  cloud: { label: "Cloud", color: "slate", Glyph: CloudIcon },
  spark: { label: "Spark", color: "coral", Glyph: SparkleIcon },
  robot: { label: "Robot", color: "purple", Glyph: BotIcon },
  terminal: { label: "Terminal", color: "gray", Glyph: TerminalIcon },
  bolt: { label: "Bolt", color: "amber", Glyph: LightningIcon },
  leaf: { label: "Leaf", color: "green", Glyph: LeafIcon },
  flask: { label: "Flask", color: "pink", Glyph: FlaskIcon },
  globe: { label: "Globe", color: "brown", Glyph: BrowserIcon },
} satisfies Record<
  IntegrationIconName,
  { label: string; color: SessionLabelColor; Glyph: typeof LakeIcon | typeof LightningIcon }
>;
