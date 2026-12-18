import {readFile, writeFile, mkdir} from "node:fs/promises";
import {load} from "cheerio";
import {validateJournal, journalPath} from "../authoring/journal.mjs";

const origin = "https://www.aaronschlossberg.com";
const base = "/updates/";
const esc = s => String(s).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const numbered = r => /^\d+$/.test(r.id);
const path = r => base + r.id + "/";
const title = r => (numbered(r) ? "Website Update #" + r.id + " — " : "") + r.title;
const date = s => new Date(s).toLocaleDateString("en-US",{timeZone:"UTC",year:"numeric",month:"long",day:s.length === 10 ? "numeric" : undefined});
const areas = r => r.area.split(",").map(x => x.trim()).filter(Boolean);
const link = (url,label) => url ? `<a href="${esc(url)}">${esc(label)}</a>` : "";
const newTab = (url,label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
const retrospective = r => r.retrospective === "yes";
function makeFormatter(writings, available) {
    const destinations = new Map([
        ["Aaron Schlossberg’s Universe","/"],["Home","/"],["About Me","/about-me/"],
        ["Projects","/projects/"],["Contact","/contact/"],["Education","/education/"],
        ["Resume","/resume/"],["Résumé","/resume/"],["Writings","/writings/"],
        ["Site Map","/site-map/"],["Sitemap page","/site-map/"],["Images","/images/"],
        ["Support","/support/"],["Favorite Quotes","/favorite-quotes/"],
        ["Info Sprawlings","/projects/info-sprawlings/"],["Fiction2Reality","/projects/fiction2reality/"],
        ["Blender article","/projects/info-sprawlings/blender/"],["Muhlenberg College","/education/muhlenberg/"],
        ["Muhlenberg","/education/muhlenberg/"],["Clubs","/education/muhlenberg/clubs/"],
        ["Fencing Club","/education/muhlenberg/clubs/fencing-club/"],
        ["fencing video","/education/muhlenberg/clubs/fencing-club/fencing-video/"],
        ["Pokémon Club","/education/muhlenberg/clubs/pokemon-club/"],
        ["board game association","/education/muhlenberg/clubs/mbga/"],
        ["CSS","/compendium/css/"],["HTML","/compendium/html/"],["Backrooms","/compendium/backrooms/"],
        ["@aaronschlossbergdotcom","https://www.instagram.com/aaronschlossbergdotcom/"],
        ["aaronschlossberg.com/support","/support/"],["Supabase","https://supabase.com/"],
        ["JSON","https://www.json.org/json-en.html"],["Open Graph","https://ogp.me/"],
        ["BreadcrumbList","https://schema.org/BreadcrumbList"]
    ]);
    const works = new Set();
    writings("[data-writing-card]").each((_,node)=>{
        const card = writings(node);
        const name = card.find("h3").first().text().trim().replaceAll("'","’");
        const href = card.find(".writings-piece-action").first().attr("href");
        if (name && href?.startsWith("/writings/") && available.has(href)) {
            destinations.set(name,href);
            works.add(name);
        }
    });
    for (const [name,url] of destinations) {
        if (!url.startsWith("/")) continue;
        if (!available.has(url)) destinations.delete(name);
        else if (url!=="/") destinations.set(url,url);
    }
    const names = [...destinations.keys()].sort((a,b)=>b.length-a.length)
        .map(k=>k.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
    const boundary = "[\\p{L}\\p{N}_]";
    const pattern = new RegExp("https?://[^\\s<>]+|(?<!"+boundary+")([“\"]?)("+names.join("|")+")(?!"+boundary+")([”\"]?)","gu");
    return text=>{
        let output="", end=0;
        const value=text.replaceAll("Aaron Schlossberg's Universe","Aaron Schlossberg’s Universe").replaceAll("Where I'm From","Where I’m From");
        for (const match of value.matchAll(pattern)) {
            const [full,left,name,right] = match;
            output+=esc(value.slice(end,match.index));
            end=match.index+full.length;
            if (!name) { output+=esc(full); continue; }
            const url=destinations.get(name);
            if (works.has(name)) {
                // Single-word titles can also be everyday words.
                if (!left && !right && !name.includes(" ")) { output+=esc(name); continue; }
                output+='“<a href="'+esc(url)+'"><span class="italic-text">'+esc(name)+'</span></a>”';
            } else {
                output+=(left?"“":"")+(url.startsWith("/")?link:newTab)(url,name)+(right?"”":"");
            }
        }
        return output+esc(value.slice(end));
    };
}
function linkedTitle(r,href) {
    const label=title(r);
    const first=label.indexOf("“");
    return first<0 ? link(href,label) : link(href,label.slice(0,first).trimEnd())+" "+esc(label.slice(first));
}
function paragraph(block, inline) {
    const lines = block.split("\n");
    const first = lines.findIndex(line=>/^[-•] /.test(line));
    if (first<0 || !lines.slice(first).every(line=>/^(  )?[-•] /.test(line))) {
        return "<p>"+inline(block).replaceAll("\n","<br>")+"</p>";
    }
    const groups=[];
    for(const line of lines.slice(first)) {
        if (line.startsWith("  ")) groups.at(-1).children.push(line.slice(4));
        else groups.push({text:line.slice(2),children:[]});
    }
    const heading=first?"<p>"+inline(lines.slice(0,first).join(" "))+"</p>":"";
    return heading+"<ul>"+groups.map(({text,children})=>{
        const nested=children.length?"<ul>"+children.map(c=>"<li>"+inline(c)+"</li>").join("")+"</ul>":"";
        return "<li>"+inline(text)+nested+"</li>";
    }).join("")+"</ul>";
}
function previewText(r) {
    // Prefer a specific passage to repeated greetings and series introductions.
    const blocks = [r.summary, ...(r.body || "").split(/\n\s*\n/)];
    const passage = blocks.find(s=>s.length>70 && !/^(Welcome |Over time, this website|This website is a collection)/i.test(s)) || blocks.join(" ");
    const text = passage.replace(/^Updates?:\s*/i,"").replace(/(?:^|\n)\s*[-•] /g," ").replace(/\s+/g," ").trim();
    if (text.length <= 215) return text;
    const prefix = text.slice(0,215);
    const sentence = Math.max(prefix.lastIndexOf(". "),prefix.lastIndexOf("! "),prefix.lastIndexOf("? "));
    if (sentence >= 105) return prefix.slice(0,sentence+1);
    return prefix.slice(0,prefix.lastIndexOf(" ") > 120 ? prefix.lastIndexOf(" ") : 210).replace(/[.,;:]+$/,"")+"…";
}

function expandable(r, content, inline) {
    // Keep title typography without nesting clickable links inside the toggle.
    const excerpt = load(inline(previewText(r)), null, false);
    excerpt("a").each((_, a) => excerpt(a).replaceWith(excerpt(a).contents()));
    const thumbnail = r.image ? `<img loading="lazy" src="${esc(r.image)}" alt="">` : "";
    return `<details class="u-expand">
        <summary aria-describedby="heading-${r.id}">
            <span class="u-preview">${thumbnail}<span>${excerpt.html()}</span></span>
            <span class="u-action u-more">Read More</span>
            <span class="u-action u-less">Show Less</span>
        </summary>
        <div class="u-reader" tabindex="0" role="region" aria-labelledby="heading-${r.id}">
            ${content}
        </div>
        <button hidden type="button" class="u-action u-collapse" aria-describedby="heading-${r.id}">Show Less</button>
    </details>`;
}

function story(r, inline, single=false) {
    const heading = single ? "h1" : "h2";
    const headingText = single ? esc(title(r)) : linkedTitle(r,path(r));
    const body = (r.body || "").split(/\n\s*\n/).filter(Boolean)
        .map(block=>paragraph(block,inline)).join("");
    const socials = [["instagram","Instagram"],["facebook","Facebook"],["linkedin","LinkedIn"]]
        .filter(([key])=>r[key]).map(([key,name])=>newTab(r[key],name));
    const related = r.link ? link(r.link,"Explore " + areas(r)[0]) : "";
    const footer = [related,...socials].filter(Boolean).join(" · ");
    const content = `${pictures(r)}<p>${inline(r.summary)}</p>${body}
        ${footer?`<div class="u-links">${footer}</div>`:""}`;
    return `<article class="u-paper" id="change-${r.id}">
        <div class="u-date">${retrospective(r)?"Retrospective · ":r.id==="holiday-2026"?"Website Intermediate Report · ":""}<time datetime="${r.date}">${date(r.date)}</time>${r.pageCount?" · "+esc(r.pageCount)+" pages at the time":""}</div>
        <${heading} id="heading-${r.id}">${headingText}</${heading}>
        ${single || (!body && !r.image && !footer) ? content : expandable(r, content, inline)}
    </article>`;
}
function pictures(r) {
    if (!r.image) return "";
    const photo = (src,label) => `<figure><img loading="lazy" src="${esc(src)}" alt="${label} ${esc(r.alt)}">${r.source==="Instagram"?"":"<figcaption>"+label+" "+esc(r.alt)+"</figcaption>"}</figure>`;
    return '<div class="j-shots">' + photo(r.image,r.after?"Before ·":"") + (r.after?photo(r.after,"After ·"):"") + "</div>";
}
export async function buildJournal(root) {
    const read = file => readFile(root + file,"utf8");
    const save = (file,text) => writeFile(root + file,text);
    const available = new Set(Object.keys(JSON.parse(await read("/data/pages.json"))));
    const inline = makeFormatter(load(await read("/writings/index.html")),available);
    const all = validateJournal(JSON.parse(await readFile(journalPath,"utf8"))).filter(r=>r.published).sort((a,b)=>b.date.localeCompare(a.date));
    const rows = all.filter(r=>r.type==="Development");
    const posts = [...rows.filter(r=>!retrospective(r)), ...rows.filter(retrospective)];
    const latest = posts[0];
    const template = await read("/updates/index.html");
    const $ = load(template);
    const rss = '<link rel="alternate" type="application/rss+xml" title="Site Updates" href="/updates/feed.xml">';
    $("head").append(rss+'<script defer src="/assets/js/pages/update-previews.js"></script>');
    const social = [
        newTab("https://www.instagram.com/aaronschlossbergdotcom/","Instagram"),
        newTab("https://www.facebook.com/aaronschlossbergofficial/","Facebook"),
        newTab("https://www.linkedin.com/in/aaronschlossberg/","LinkedIn"),
        newTab(base+"feed.xml","RSS")
    ].join(" · ");
    $("#journal-content").html(`
        <div class="u-paper u-intro"><h1>Building the Universe</h1>
        <p>Every so often I write about what I’ve been working on here, why I made a change, and what I learned along the way.</p>
        <div class="u-links">${social}</div>
        ${posts.length>1?`<details><summary>Jump to an Update</summary><ul>${posts.map(r=>`<li>${linkedTitle(r,"#change-"+r.id)}</li>`).join("")}</ul></details>`:""}</div>
        ${posts.filter(r=>!retrospective(r)).map(r=>story(r,inline)).join("")}
        ${posts.some(retrospective)?'<h2 class="u-retrospectives">Looking Back</h2>':""}
        ${posts.filter(retrospective).map(r=>story(r,inline)).join("")}`);
    await save(base+"index.html",$.html());
    for (const [i,r] of posts.entries()) {
        const p = load(template);
        const url = origin+path(r);
        p("title").text(title(r)+" | Aaron Schlossberg’s Universe");
        p("link[rel=canonical]").attr("href",url);
        p("meta[property='og:url']").attr("content",url);
        p("meta[property='og:title'],meta[name='twitter:title']").attr("content",title(r));
        p("meta[name=description],meta[property='og:description'],meta[name='twitter:description']").attr("content",r.summary);
        p("script[type='application/ld+json']").remove();
        const crumbs = [["Home","/"],["Site Updates",base],[title(r),path(r)]];
        const schema = {"@context":"https://schema.org","@type":"BreadcrumbList",itemListElement:crumbs.map(([name,item],j)=>({"@type":"ListItem",position:j+1,name,item:origin+item}))};
        p("head").append(rss+'<script type="application/ld+json">'+JSON.stringify(schema).replaceAll("<","\\u003c")+'</script>');
        p(".breadcrumbs li").last().html(link(base,"Site Updates")).removeAttr("aria-current").after('<li aria-current="page">'+esc(title(r))+'</li>');
        const adjacent = (n,label)=>posts[n] && retrospective(posts[n])===retrospective(r)?link(path(posts[n]),label):"";
        p("#journal-content").html(`${story(r,inline,true)}<nav class="u-nav" aria-label="Update navigation">${adjacent(i+1,"← Previous")} ${link(base+"#change-"+r.id,"All Updates")} ${adjacent(i-1,"Next →")}</nav>`);
        await mkdir(root+path(r),{recursive:true});
        await save(path(r)+"index.html",p.html());
    }
    const xml = "/sitemaps/sitemap-pages.xml";
    await save(xml,(await read(xml)).replace("</urlset>",posts.map(r=>"<url><loc>"+origin+path(r)+"</loc></url>").join("\n")+"\n</urlset>"));
    if (latest) {
        const home = load(await read("/index.html"));
        home("#latest-update h2").after(`
            <div class="update-lead">
                <time datetime="${latest.date}">${date(latest.date)}</time>
                <h3>${linkedTitle(latest,path(latest))}</h3>
                <p>${inline(latest.summary)}</p>
            </div>`);
        home("#latest-update .update-actions").prepend(link(path(latest),"Read the Update"));
        home("head").append(rss);
        await save("/index.html",home.html());
    }
    await save(base+"feed.xml",`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Building the Universe</title><link>${origin+base}</link><description>Site updates from Aaron Schlossberg</description>
${rows.map(r=>`<item><title>${esc(title(r))}</title><link>${origin+path(r)}</link><guid>${origin+path(r)}</guid><description>${esc(r.summary)}</description>${r.date.length===10?"<pubDate>"+new Date(r.date).toUTCString()+"</pubDate>":""}</item>`).join("\n")}
</channel></rss>`);
    return rows.map(r => ({
        id: "updates:" + r.id, url: path(r), title: title(r), section: "Site Updates",
        topics: [r.type, ...areas(r)], summary: r.summary
    }));
}
