import { formatDuration } from "../time";

export function Duration(props: { value: number | undefined }) {
  return formatDuration(props.value) || null;
}
