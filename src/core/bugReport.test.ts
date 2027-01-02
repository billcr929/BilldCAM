import { describe, expect, test } from 'vitest';
import { unzipJson } from '../cam/unzip';
import { ISSUES_URL, issueUrl, reportText, withoutUserName, type ReportFacts } from './bugReport';
import { zip } from './zip';

const facts = (what: string): ReportFacts => ({ about: 'Bug', what, version: '0.1.0', facts: [['Units', 'in']], errors: ['Could not open C:\\Users\\Pat Smith\\sign.billd'] });

describe('bug report', () => {
  test('the text has everything but the user name', () => {
    expect(reportText(facts(' Pocket is upside down\n'))).toBe('Pocket is upside down\n\nAbout: Bug\nBilldCAM: 0.1.0\nUnits: in\n\nErrors:\nCould not open C:\\Users\\…\\sign.billd\n');
    expect(withoutUserName('/home/pat/a.svg')).toBe('/home/…/a.svg');
  });

  test('GitHub gets the text, and a long one is cut to fit', () => {
    const url = new URL(issueUrl(facts('Tabs & #1 missing\nSecond line'), 'report.zip'));
    expect(url.origin + url.pathname).toBe(ISSUES_URL);
    expect(url.searchParams.get('title')).toBe('Bug: Tabs & #1 missing');
    expect(url.searchParams.get('body')).toContain('Second line');
    expect(url.searchParams.get('body')).toContain('report.zip');
    const long = issueUrl(facts('🪵é'.repeat(5000)), 'report.zip');
    expect(long.length).toBeLessThanOrEqual(7000);
    expect(new URL(long).searchParams.get('body')).toContain('the rest is in the report file');
  });

  test('the zip opens again', async () => {
    const data = new TextEncoder().encode(JSON.stringify({ job: 'é'.repeat(500) }));
    const file = new Uint8Array(await (await zip([{ name: 'job.json', data }])).arrayBuffer());
    expect(JSON.parse(await unzipJson(file))).toEqual({ job: 'é'.repeat(500) });
  });
});
