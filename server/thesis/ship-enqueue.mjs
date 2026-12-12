export async function enqueueThesisShip(client, project) {
  const cycle = Math.max(1, Number(project.cycle ?? 1));
  await client.query(
    `INSERT INTO thesis_ships (project_id, cycle, status, attempts, last_error, ship_id, next_attempt_at, claimed_at, sent_at, updated_at)
     VALUES ($1, $2, 'pending', 0, '', NULL, now(), NULL, NULL, now())
     ON CONFLICT (project_id) DO UPDATE SET cycle = $2, status = 'pending', attempts = 0, last_error = '', ship_id = NULL, next_attempt_at = now(), claimed_at = NULL, sent_at = NULL, updated_at = now()`,
    [project.id, cycle],
  );
  await client.query("UPDATE projects SET thesis_sequence = 0, thesis_stage = NULL, thesis_phase = 'processing' WHERE id = $1", [project.id]);
}
