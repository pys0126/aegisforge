import { memo } from "react";
import { HallCanvas as Hall2DInner } from "./hall2d";
import type { IdleAssignment } from "./hall-layout";
import type { Role } from "./ui";

// 办公大厅只保留 CPU 渲染的等距 2.5D（Canvas 2D）：
// 不再加载 WebGL/Three.js 3D 场景，无渲染模式切换，
// 所有设备同一套大厅，角色状态、名牌、聚焦详情与空闲活动不变。
function HallCanvasInner({
  roles, selectedId, onSelect, idleAssignments, siteName,
}: {
  roles: Role[]; selectedId: number | null;
  onSelect: (id: number | null) => void;
  idleAssignments: ReadonlyMap<number, IdleAssignment>;
  siteName?: string;
}) {
  return (
    <Hall2DInner
      roles={roles} selectedId={selectedId} onSelect={onSelect}
      idleAssignments={idleAssignments} siteName={siteName}
    />
  );
}

export const HallCanvas = memo(HallCanvasInner);
