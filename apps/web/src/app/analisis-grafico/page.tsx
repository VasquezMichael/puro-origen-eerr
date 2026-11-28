"use client";
import { useSession } from "../session-context";
import { GraphicWorkspace } from "./workspace";

export default function GraphicPage() {
  const { user } = useSession();
  return <GraphicWorkspace user={user} />;
}
