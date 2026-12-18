import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import {
  projectIconRpc,
  resolveProjectReference,
  type ProjectLabelInput,
} from "../shared/project";

export interface ProjectIdentity {
  name: string;
  icon: string | null;
}

export function useProjectIdentity(
  hostId: string,
  input: ProjectLabelInput | null,
  enabled = true,
): ProjectIdentity {
  const rpc = useRpc(projectIconRpc);
  const fallback = resolveProjectReference(input ?? {});
  const key = input ? `${hostId}:${input.projectId || input.rootPath || input.displayName || ""}` : "";
  const query = useQuery({
    queryKey: ["agent-hud", "project", key, fallback.name],
    enabled: Boolean(key) && enabled,
    staleTime: Infinity,
    retry: false,
    queryFn: () =>
      rpc({
        key,
        displayName: input?.displayName ?? null,
        rootPath: input?.rootPath ?? null,
        projectId: input?.projectId ?? null,
      }),
  });
  return {
    name: query.data?.name ?? fallback.name,
    icon: query.data?.dataUrl ?? null,
  };
}
