import {expect,it} from 'vitest';
import {readTrending} from './trendingDaily.js';
it('reads individual repository articles and never substitutes the listing',async()=>{
  const rows = await readTrending(async url => ({
    url,text:'404',html:url.endsWith('trending')
      ? ['a/b','a/c','a/b'].map(n=>'<article><h2><a href="/'+n+'">description</a></h2></article>').join('')
      : url.endsWith('a/b') ? '<article class="markdown-body">'+'usage '.repeat(80)+'</article>' : ''
  }));
  expect(rows.map(r=>r.name)).toEqual(['a/b','a/c']);
  expect(rows[0].body).toContain('usage');
  expect(rows[1].body).toBe('');
});
