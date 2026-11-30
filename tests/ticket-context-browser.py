"""Real Chromium DOM rehearsal of the integrated portal ticket-context functions.
Requires Python playwright and a local Chromium executable; no network or real API.
Run: python tests/ticket-context-browser.py
"""
import os
import shutil
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

SOURCE = (Path(__file__).resolve().parents[1] / 'Enterprise/portal/index.html').read_text()
CONTEXT = SOURCE.split('async function openTicketContext(index) {', 1)[1].split('async function downloadTicketsCsv() {', 1)[0]
CREATE = SOURCE.split('async function createManualTicket() {', 1)[1].split('// ---------------------------------------------------------------- Security & Audit', 1)[0]
HTML = '''<!doctype html><meta charset="utf-8"><div id="ticket_context"></div>
<input id="t_title"><input id="t_agent"><select id="t_sev"><option>Medium</option></select><textarea id="t_description"></textarea>
<script>let ticketPageRows=[{id:'ticket-1',system:'internal'}];
// about:blank isolated fixture: storage, UUID generation, and fetch are test doubles.
Object.defineProperty(window,'localStorage',{value:{getItem:key=>key==='auth_token'?'fixture-token':null}});
if(typeof crypto.randomUUID!=='function')Object.defineProperty(crypto,'randomUUID',{value:()=> '12345678-1234-4abc-8abc-123456789abc'});
let posts=[],failOnce=false;
window.fetch=async(path,opts)=>{if(opts.headers.Authorization!=='Bearer fixture-token')return {ok:false};
 const reply=json=>({ok:true,json:async()=>json});
 if(path==='/api/v1/tickets/ticket-1')return reply({id:'ticket-1',system:'internal',description:'line one\\n<img src=x onerror=alert(1)>'});
 if(path.startsWith('/api/v1/tickets/ticket-1/notes')){
  if(opts.method==='POST'){posts.push(JSON.parse(opts.body));if(failOnce&&posts.length===1)return {ok:false};return reply({ok:true,note:posts.at(-1)});}
  if(path.includes('offset=20'))return reply({items:[{actor_user_id:2,created_at:'2026-11-27',body:'older note'}],next_offset:null});
  return reply({items:[{actor_user_id:1,created_at:'2026-11-27',body:'<scr'+'ipt>not markup</scr'+'ipt>'}],next_offset:20});
 }return {ok:false};};
let created=null;async function api(path,opts){created={path,body:JSON.parse(opts.body)};return {ok:true,ticket:{id:'ticket-1'}}}function renderIntegrations(){}window.alert=()=>{};
async function openTicketContext(index) {''' + CONTEXT + '\nasync function createManualTicket() {' + CREATE + '</script>'

class TicketBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('chromium'), headless=True, args=['--no-sandbox'])
    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
    def setUp(self):
        self.page = self.browser.new_page()
        self.page.set_content(HTML)
    def tearDown(self):
        self.page.close()
    def open(self):
        self.page.evaluate('openTicketContext(0)')
        expect(self.page.get_by_text('line one', exact=False)).to_be_visible()
    def test_private_context_renders_literal_text_and_paginates(self):
        self.open()
        expect(self.page.get_by_text('<script>not markup</script>',exact=True)).to_be_visible()
        expect(self.page.locator('#ticket_context img, #ticket_context script')).to_have_count(0)
        self.page.get_by_role('button',name='Load more notes').click()
        expect(self.page.get_by_text('older note',exact=True)).to_be_visible()
        expect(self.page.get_by_role('button',name='Load more notes')).to_be_hidden()
        self.page.get_by_role('button',name='Close details').click()
        expect(self.page.locator('#ticket_context section')).to_have_count(0)
    def test_unconfirmed_note_retries_same_id_and_text(self):
        self.page.evaluate("failOnce=true")
        self.open()
        input_box=self.page.get_by_role('textbox',name='Technician note (do not include secrets)')
        input_box.fill('diagnosis details')
        self.page.get_by_role('button',name='Save note').click()
        expect(self.page.get_by_text('Note save unconfirmed.',exact=False)).to_be_visible()
        input_box.fill('different')
        self.page.get_by_role('button',name='Save note').click()
        expect(self.page.get_by_text('Restore the original note text',exact=False)).to_be_visible()
        self.assertEqual(self.page.evaluate("posts.length"),1)
        input_box.fill('diagnosis details')
        self.page.get_by_role('button',name='Save note').click()
        expect(self.page.get_by_text('Note saved.',exact=True)).to_be_visible()
        self.assertEqual(self.page.evaluate("posts[0]"),self.page.evaluate("posts[1]"))
        expect(input_box).to_have_value('')
    def test_ticket_creation_transmits_description(self):
        self.page.locator('#t_title').fill('disk issue')
        self.page.locator('#t_description').fill('line one\nline two')
        self.page.evaluate('createManualTicket()')
        self.assertEqual(self.page.evaluate('created.body.description'),'line one\nline two')
        self.assertEqual(self.page.evaluate('created.path'),'/api/tickets/create')

if __name__ == '__main__':
    unittest.main(verbosity=2)
