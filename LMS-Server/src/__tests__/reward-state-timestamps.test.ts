import { describe, it, expect } from 'vitest';
import './setup.js';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../config/database.js';
import { activateReward } from '../services/rewards/rewardService.js';

describe('reward milestone timestamps', () => {
  it('records when a funded reward is activated, and when it last changed', () => {
    const teacher = uuidv4();
    db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'T', ?, 'hash', 'lecturer')").run(teacher, `${teacher}@test.invalid`);
    db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, 'role_teacher')").run(teacher);
    const groupId = uuidv4();
    db.prepare("INSERT INTO user_groups (id, name, group_type, owner_user_id) VALUES (?, 'Class', 'class', ?)").run(groupId, teacher);
    const student = uuidv4();
    db.prepare("INSERT INTO users (id, name, email, password_hash, role) VALUES (?, 'S', ?, 'hash', 'student')").run(student, `${student}@test.invalid`);
    db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, 'role_student')").run(student);
    db.prepare('INSERT INTO user_group_members (group_id, user_id) VALUES (?, ?)').run(groupId, student);
    const rewardId = uuidv4();
    db.prepare(`INSERT INTO rewards (id, creator_user_id, scope_type, scope_id, reward_type, amount_stroops, max_recipients, description, status, idempotency_key, updated_at)
      VALUES (?, ?, 'teacher_class', ?, 'custom', 1000000, 1, 'Well Done', 'funded', ?, '2000-01-01 00:00:00')`).run(rewardId, teacher, groupId, uuidv4());

    expect(activateReward(rewardId, teacher, uuidv4()).status).toBe('active');
    const row = db.prepare('SELECT activated_at, updated_at FROM rewards WHERE id = ?').get(rewardId) as { activated_at: string | null; updated_at: string };
    expect(row.activated_at).toMatch(/^\d{4}-\d{2}-\d{2} /);
    expect(row.updated_at).not.toBe('2000-01-01 00:00:00');

  });
});
