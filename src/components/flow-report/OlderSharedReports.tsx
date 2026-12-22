import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { PUBLIC_SITE_URL } from "@/lib/site";
import { saveSharing, type FlowReport } from "@/hooks/useFlowAnalysis";

type SharedReportRow = Pick<FlowReport, "id" | "created_at" | "certificate_id" | "share_token" | "share_enabled">;

interface Props {
  projectId: string;
  currentReportId: string;
}

/** The project's earlier reports that have a share link, each with its own
 *  switch: only the latest report can be opened, and a new analysis leaves the
 *  earlier links working. Links already switched off stay listed, so that a
 *  badge's QR code can be made to work again. */
export function OlderSharedReports({ projectId, currentReportId }: Props) {
  const [reports, setReports] = useState<SharedReportRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("flow_reports")
        .select("id, created_at, certificate_id, share_token, share_enabled")
        .eq("project_id", projectId)
        .neq("id", currentReportId)
        .not("share_token", "is", null)
        .order("created_at", { ascending: false });
      if (cancelled) return;
      if (error) console.error("Failed to load older shared reports:", error);
      setFailed(!!error);
      setReports(data ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, currentReportId]);

  const handleToggle = async (id: string, enabled: boolean) => {
    setSaving(true);
    const saved = await saveSharing(id, { share_enabled: enabled });
    setSaving(false);
    if (saved) setReports((rows) => rows.map((r) => (r.id === id ? { ...r, ...saved } : r)));
  };

  if (failed) {
    return (
      <p className="border-t border-border pt-3 text-xs text-muted-foreground">
        Your older shared reports could not be loaded. Reload the page to try again.
      </p>
    );
  }
  if (reports.length === 0) return null;

  return (
    <div className="border-t border-border pt-3 space-y-2">
      <h5 className="text-xs font-medium text-muted-foreground">Older reports with a share link</h5>
      <p className="text-[10px] text-muted-foreground italic leading-relaxed">
        Running FLOW again does not turn off the links of earlier reports. You can do that here.
      </p>
      <ul className="max-h-48 overflow-y-auto space-y-2">
        {reports.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span className="text-foreground">
              {new Date(r.created_at).toLocaleString()}
              {r.certificate_id && <span className="text-muted-foreground"> · #{r.certificate_id}</span>}
            </span>
            <span className="ml-auto flex items-center gap-2 text-muted-foreground">
              {r.share_enabled && (
                <a
                  href={`${PUBLIC_SITE_URL}/report/${r.share_token}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:text-primary/80"
                >
                  Open
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {r.share_enabled ? "Sharing enabled" : "Sharing disabled"}
              <Switch
                checked={!!r.share_enabled}
                onCheckedChange={(enabled) => handleToggle(r.id, enabled)}
                disabled={saving}
                aria-label={`Share the report of ${new Date(r.created_at).toLocaleString()}`}
              />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
