import type { ProjectSlotProps } from '@/shell';
import { AutonomyPicker } from './autonomy';

export function ProjectAutonomyStep({ projectId }: ProjectSlotProps) {
  return <AutonomyPicker place={{ projectId }} />;
}
