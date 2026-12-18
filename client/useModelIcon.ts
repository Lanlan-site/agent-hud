import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { modelIconRpc } from "../shared/model";

export function useModelIcon(family: string | null): string | null {
  const rpc = useRpc(modelIconRpc);
  const query = useQuery({
    queryKey: ["agent-hud", "model-icon", family ?? ""],
    enabled: Boolean(family),
    staleTime: Infinity,
    retry: false,
    queryFn: () => rpc({ family: family ?? "" }),
  });
  return query.data?.dataUrl ?? null;
}
