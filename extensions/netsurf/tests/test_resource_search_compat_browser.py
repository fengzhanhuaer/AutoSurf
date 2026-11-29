from pathlib import Path

import pytest
from playwright.async_api import async_playwright


@pytest.mark.asyncio
async def test_reference_search_variants_and_empty_result_safety():
    source = Path(__file__).resolve().parents[1]
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(channel="chromium", headless=True)
        try:
            page = await browser.new_page()
            for name in ["catalog.js", "site-rules.js", "sites.js", "resource-search.js"]:
                await page.add_script_tag(path=str(source / name))
            result = await page.evaluate("""() => {
                const search = NetSurfResourceSearch;
                const parse = (id, html) => {try {return {items:search.parse(NetSurfSites.get(id),html)}} catch(error) {return {error:error.message}}};
                const authenticated = '<div id="info_block"><a href="/userdetails.php?id=42">fixture</a></div><form action="torrents.php"><input name="search"></form>';
                const empty = message => authenticated + '<table class="mainouter"><tr><td><h2>'+message+'</h2></td></tr></table>';
                const row = (id, title, download=true) => '<tr><td>电影</td><td><a href="/details.php?id='+id+'" title="'+title+'">'+title+'</a></td><td>1 GB</td><td>'+(download?'<a href="/download.php?id='+id+'">下载</a>':'公告')+'</td></tr>';
                const header = '<tr><th>类型</th><th>标题</th><th>大小</th><th>下载</th></tr>';
                return {
                    empty1:parse('1ptba.com',empty('没有找到符合条件的种子')),
                    empty52:parse('52pt.site',empty('沒有種子')),
                    english:parse('hdsky.me',empty('No torrents found.')),
                    falseEmpty:parse('1ptba.com','<div>没有找到符合条件的种子</div>'),
                    announcement:parse('1ptba.com',authenticated+'<p>论坛公告：没有种子也可以讨论</p>'),
                    permission:parse('1ptba.com',empty('没有权限查看资源')),
                    permissionTemporary:parse('1ptba.com',empty('暂无权限查看资源')),
                    hidden:parse('1ptba.com',authenticated+'<div hidden>没有找到符合条件的种子</div><div id="app"></div>'),
                    login:parse('1ptba.com',empty('没有找到符合条件的种子')+'<input type="password">'),
                    challenge:parse('1ptba.com',empty('没有找到符合条件的种子')+'<h1>Just a moment</h1>'),
                    torrents52:parse('52pt.site','<table class="torrents">'+header+row(1,'公告',false)+row(2,'真实资源')+'</table>'),
                    gazelle:parse('jpopsuki.eu','<table class="torrent_table"><tr><th>Name</th><th>Size</th><th>Seeders</th></tr><tr><td><a title="Download" href="/torrents.php?action=download&amp;id=45">Download</a><a href="/torrents.php?torrentid=45">Live Concert</a></td><td>500 MB</td><td>8</td></tr></table>')
                };
            }""")
            for name in ["empty1", "empty52", "english"]:
                assert result[name] == {"items": []}, (name, result[name])
            for name in ["falseEmpty", "announcement", "permission", "permissionTemporary", "hidden"]:
                assert "error" in result[name], (name, result[name])
            assert "登录" in result["login"]["error"]
            assert "安全验证" in result["challenge"]["error"]
            assert [item["title"] for item in result["torrents52"]["items"]] == ["真实资源"]
            assert result["gazelle"]["items"][0]["title"] == "Live Concert"
            assert result["gazelle"]["items"][0]["url"] == "https://jpopsuki.eu/torrents.php?torrentid=45"
        finally:
            await browser.close()
