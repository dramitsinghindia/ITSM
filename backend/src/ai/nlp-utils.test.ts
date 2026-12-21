import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  analyzeEscalationRisk,
  draftKnowledgeArticle,
  redactPii,
  summarizeThread,
} from './nlp-utils';

describe('ITSM NLP utilities', () => {
  it('redacts emails, IPs, bearer tokens, secret kv pairs, and phone numbers', () => {
    const raw =
      'Contact alice@acme.com or 555-123-4567 from 10.0.1.45 using Bearer abc.def.ghi api_key=sk-12345';
    const clean = redactPii(raw);
    assert.equal(clean.includes('alice@acme.com'), false);
    assert.equal(clean.includes('10.0.1.45'), false);
    assert.equal(clean.includes('abc.def.ghi'), false);
    assert.equal(clean.includes('sk-12345'), false);
    assert.equal(clean.includes('555-123-4567'), false);
    assert.ok(clean.includes('[REDACTED_EMAIL]'));
    assert.ok(clean.includes('[REDACTED_IP]'));
    assert.ok(clean.includes('[REDACTED_TOKEN]'));
    assert.ok(clean.includes('[REDACTED_PHONE]'));
  });

  it('scores escalation risk accurately', () => {
    const low = analyzeEscalationRisk('Could you update my display name when convenient?');
    assert.equal(low.level, 'low');

    const high = analyzeEscalationRisk(
      'Production down for all users! Urgent escalation required before SLA breach, CEO asking.',
    );
    assert.equal(high.level, 'high');
    assert.ok(high.signals.includes('production_outage'));
    assert.ok(high.signals.includes('executive_escalation'));
  });

  it('never leaks internal work notes into public summaries', () => {
    const comments = [
      { author: 'user1', body: 'Checkout fails with 500.', visibility: 'public' as const },
      { author: 'agent2', body: 'INTERNAL: rotate password=supersecret', visibility: 'internal' as const },
      { author: 'agent1', body: 'We are investigating the checkout error.', visibility: 'public' as const },
    ];
    const pub = summarizeThread({
      ticketNumber: 'INC-000101',
      title: 'Checkout 500 errors',
      status: 'in_progress',
      comments,
      audience: 'public',
    });
    assert.equal(pub.omittedInternalComments, 1);
    assert.equal(pub.bullets.join(' ').includes('INTERNAL'), false);
    assert.equal(pub.bullets.join(' ').includes('supersecret'), false);

    const internal = summarizeThread({
      ticketNumber: 'INC-000101',
      title: 'Checkout 500 errors',
      status: 'in_progress',
      comments,
      audience: 'internal',
    });
    assert.equal(internal.omittedInternalComments, 0);
  });

  it('drafts a PII-redacted KB article requiring human review', () => {
    const draft = draftKnowledgeArticle({
      title: 'Orders DB timeout for bob@acme.com',
      description: 'Seeing timeouts from 10.2.3.4 on checkout.',
      resolutionNote: 'Increased pool size using token=xyz999.',
      category: 'Database',
      tags: ['postgres', 'timeout'],
    });
    assert.equal(draft.status, 'draft');
    assert.equal(draft.requiresHumanReview, true);
    assert.equal(draft.title.includes('bob@acme.com'), false);
    assert.equal(draft.symptoms.includes('10.2.3.4'), false);
    assert.equal(draft.resolution.includes('xyz999'), false);
    assert.deepEqual(draft.tags, ['database', 'postgres', 'timeout']);
  });
});
