"""Independent file-format reader checks; requires openpyxl and pdftotext.
Run on the package or the transformed repo; no production data or network.
"""
import csv
import json
import pathlib
import shutil
import subprocess
import tempfile
import unittest
import zipfile
import xml.etree.ElementTree as ET
from openpyxl import load_workbook
ROOT=pathlib.Path(__file__).resolve().parents[1]
MODULE=ROOT/'src'/'report-center.js'
if not MODULE.exists(): MODULE=ROOT/'report-center.js'
CSV_MODULE=ROOT/'src'/'report-csv-fixture.js'
if not CSV_MODULE.exists(): CSV_MODULE=ROOT/'safe-csv-export.js'

class ExportReadback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.dir=pathlib.Path(cls.tmp.name)
        script=r'''import fs from 'node:fs';
import {reportCSV,reportXLSX,reportPDF} from MODULE_URL;
const r={kind:'assets',title:'Asset inventory',generated_at:'2026-11-26T00:00:00.000Z',scope:'CURRENT_WORKSPACE',coverage:'REQUESTED_PAGE_NOT_FLEET_ATTESTATION',filters:{q:'Mumbai'},next_cursor:{after:'dev-1'},columns:['Device','Hostname','RAM GB','Comment','Optional'],rows:[['dev-1','=HYPERLINK("https://example.invalid")',16,'Mumbai & <office> (A) \\ हिंदी',null],...Array.from({length:24},(_,i)=>['dev-'+(i+2),'Host '+(i+2),i,'Text line '+i,null])],compliance_verified:false,scheduled_delivery:false};
import {csvRow} from CSV_URL;
const out=process.argv[1];fs.writeFileSync(out+'/sample.xlsx',reportXLSX(r));fs.writeFileSync(out+'/sample.pdf',reportPDF(r));fs.writeFileSync(out+'/sample.csv',reportCSV(r,csvRow));'''.replace('MODULE_URL',json.dumps(MODULE.as_uri())).replace('CSV_URL',json.dumps(CSV_MODULE.as_uri()))
        subprocess.run(['node','--input-type=module','-e',script,str(cls.dir)],check=True)
    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()
    def test_zip_integrity_and_only_fixed_internal_parts(self):
        with zipfile.ZipFile(self.dir/'sample.xlsx') as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(set(z.namelist()),{'[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/worksheets/sheet1.xml','xl/worksheets/sheet2.xml'})
            for name in z.namelist():
                doc=ET.fromstring(z.read(name))
                self.assertFalse(any(x.tag.endswith('}f') or x.attrib.get('TargetMode')=='External' for x in doc.iter()))
    def test_excel_reader_values_types_and_scope(self):
        wb=load_workbook(self.dir/'sample.xlsx',data_only=False)
        self.assertEqual(wb.sheetnames,['Scope','Data'])
        data=wb['Data']; self.assertEqual(data.max_row,26)
        self.assertEqual(data['B2'].data_type,'s');self.assertEqual(data['B2'].value,'=HYPERLINK("https://example.invalid")')
        self.assertEqual(data['C2'].value,16);self.assertEqual(data['C2'].data_type,'n')
        self.assertEqual(data['D2'].value,'Mumbai & <office> (A) \\ हिंदी');self.assertIsNone(data['E2'].value)
        self.assertEqual(wb['Scope']['B4'].value,'REQUESTED_PAGE_NOT_FLEET_ATTESTATION')
        self.assertEqual(wb['Scope']['B8'].value,'No');wb.close()
    def test_pdf_independent_reader_all_pages(self):
        tool=shutil.which('pdftotext');self.assertIsNotNone(tool,'pdftotext is required for independent PDF reader acceptance')
        output=subprocess.check_output([tool,'-layout',str(self.dir/'sample.pdf'),'-'],text=True)
        self.assertIn('Page 1 /',output);self.assertIn('REQUESTED_PAGE_NOT_FLEET_ATTESTATION',output)
        self.assertIn('=HYPERLINK("https://example.invalid")',output);self.assertIn('Mumbai & <office> (A) \\',output)
        self.assertIn('[U+939]',output);self.assertIn('Record 25',output);self.assertIn('Text line 23',output)
        self.assertGreater(output.count('\f'),1)
    def test_csv_reader_formula_guard_and_row_count(self):
        with open(self.dir/'sample.csv',encoding='utf-8',newline='') as f: rows=list(csv.reader(f))
        self.assertEqual(rows[3][1],'REQUESTED_PAGE_NOT_FLEET_ATTESTATION');self.assertEqual(rows[10][1],"'=HYPERLINK(\"https://example.invalid\")");self.assertEqual(rows[-1][3],'Text line 23');self.assertEqual(len(rows),35)

if __name__=='__main__': unittest.main(verbosity=2)
