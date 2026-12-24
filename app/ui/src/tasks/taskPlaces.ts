/** Where the user was in the tasks of a project. The Tasks tab unmounts when another tab of
 *  its group is shown, as the design file of a task. */
export type TaskPlace = { selected: string | null; open: string | null; scrollTop: number }

const places = new Map<string, TaskPlace>()

export const taskPlace = (project: string): TaskPlace =>
  places.get(project) ?? { selected: null, open: null, scrollTop: 0 }

export function keepTaskPlace(project: string, change: Partial<TaskPlace>): void {
  places.set(project, { ...taskPlace(project), ...change })
}
