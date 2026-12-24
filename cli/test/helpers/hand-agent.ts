/** An agent that a person starts by hand in a shell. Run the script with a copy of bash that
 *  has the name of the provider, so that the process table is as with a real one.
 *
 *  A line `<Event> <json>` runs that hook as a child, `tool <command>` a command, and `quit`
 *  ends the agent. `yaco` is the path of the launcher. */
export const handAgentScript = (yaco: string): string => `
printf '\\342\\235\\257 \\n'
while IFS=' ' read -r event json; do
  [ "$event" = quit ] && exit 0
  [ "$event" = tool ] && { bash -c "$json"; continue; }
  printf '%s' "$json" | bash -c "'${process.execPath}' '${yaco}' agent hook-event $event"
  echo "did $event"
done
`;
