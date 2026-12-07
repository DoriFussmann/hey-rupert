import type { ReactNode } from "react";
import { FramingRoom } from "@/app/admin/clients/[id]/framing/framing-room";
import { FlowPanel } from "@/components/flow/flow-layout";
import type { CompanyBrief, BriefTopic, DeckTopic, FounderQuestion, SellingPoint } from "@/lib/brief";
import type { BriefFiles, BriefNarrative, BriefVersionRow } from "@/lib/brief-server";

export type BriefPanelData = {
  brief: CompanyBrief | null;
  versions: BriefVersionRow[];
  questions: FounderQuestion[];
  topics: BriefTopic[];
  files: BriefFiles;
  filesError: string | null;
  linkedinUrls: string[];
  sellingPoints: SellingPoint[];
  deckTopics: DeckTopic[];
  narrative: BriefNarrative;
  canBuild: boolean;
  buildNote: string | null;
  error: string | null;
};

/**
 * The Narrative step on the client page: the Company Brief room. `aside` is
 * the client's comments on the narrative, shown at the top of the room's left
 * column.
 */
export function BriefPanel({ clientId, data, claudeReady, founderName, clientEmail, aside = null }: { clientId: string; data: BriefPanelData; claudeReady: boolean; founderName: string; clientEmail: string; aside?: ReactNode }) {
  return (
    <section id="setup-brief" className="mt-lg scroll-mt-lg">
        {data.error ? (
          <div className="grid gap-md">
            {aside}
            <FlowPanel title="Company Brief">
              <p role="alert" className="text-body-sm text-error">{data.error}</p>
            </FlowPanel>
          </div>
        ) : (
          <FramingRoom
            clientId={clientId}
            initialBrief={data.brief}
            initialVersions={data.versions}
            founderQuestions={data.questions}
            topics={data.topics}
            initialLinkedin={data.files}
            linkedinError={data.filesError}
            linkedinUrls={data.linkedinUrls}
            sellingPoints={data.sellingPoints}
            deckTopics={data.deckTopics}
            narrative={data.narrative}
            canBuild={data.canBuild}
            buildNote={data.buildNote}
            claudeReady={claudeReady}
            founderName={founderName}
            clientEmail={clientEmail}
            aside={aside}
          />
        )}
    </section>
  );
}
