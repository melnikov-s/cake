import { Layer } from "effect";
import { DiscussionTitleRequests } from "../../../src/services/discussion-sessions/DiscussionTitleRequests";
import { globalArtifactTestLayer } from "./globalArtifactTestLayer";
import { unusedAutomationEndpointCapabilities } from "./automationEndpointCapabilities";
import { PiSettings } from "../../../src/services/pi/PiSettings";
import { McpSettings } from "../../../src/services/pi/McpSettings";
import { DiskWrites } from "../../../src/services/diagnostics/DiskWrites";
import { ProcessUse } from "../../../src/services/diagnostics/ProcessUse";
import { ResourceIncidents } from "../../../src/services/diagnostics/ResourceIncidents";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { SessionCoordination } from "../../../src/services/session-catalogs/SessionCoordination";
import { coordinationStorageHarness } from "./coordinationStorageHarness";
import { noLinkedImages } from "../../helpers/fakes/linkedImages";
import { TriggerTestLive } from "./triggerTestLayer";
import { modelPresetPromptsTestLayer } from "./modelPresetPrompts";

/** Shared agent controls for session tests; unexpected external calls fail loudly. */
export const AgentControlTestLive = Layer.mergeAll(
  TriggerTestLive,
  DiscussionTitleRequests.layer,
  modelPresetPromptsTestLayer,
  globalArtifactTestLayer,
  unusedAutomationEndpointCapabilities,
  SessionCoordination.layer.pipe(
    Layer.provide(Layer.suspend(() => coordinationStorageHarness().layer)),
  ),
  noLinkedImages(),
  Layer.mock(PiSettings, {}),
  Layer.mock(McpSettings, {}),
  Layer.mock(WidgetPackages, { directory: "/test/widgets" }),
  Layer.mock(DiskWrites, {}),
  Layer.mock(ProcessUse, {}),
  Layer.mock(ResourceIncidents, {}),
);
