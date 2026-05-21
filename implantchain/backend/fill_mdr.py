#!/usr/bin/env python3
"""
fill_mdr.py — fills FDA Form 3500A with ImplantChain event data
Fills BOTH AcroForm layer (browser PDF viewers) and XFA layer (Adobe Acrobat).
Reads JSON from stdin, writes filled PDF to stdout.
"""
import sys, json, io, os, re, zlib, copy
from datetime import datetime
from pypdf import PdfReader, PdfWriter

TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'FDA-3500A.pdf')

def fmt_date(iso):
    if not iso: return ''
    try:
        return datetime.strptime(str(iso)[:10], '%Y-%m-%d').strftime('%d-%b-%Y')
    except:
        return str(iso)

def sv(xml_bytes, tag, value):
    """Set XFA XML field value — handles tags with embedded newlines."""
    v    = str(value).replace('&','&amp;').replace('<','&lt;').replace('>','&gt;').encode()
    t    = re.escape(tag).encode()
    repl = b'<' + tag.encode() + b'>' + v + b'</' + tag.encode() + b'>'
    xml_bytes = re.sub(b'<' + t + b'\\s*/>', repl, xml_bytes)
    xml_bytes = re.sub(b'<' + t + b'\\s*>.*?</' + t + b'\\s*>', repl, xml_bytes, flags=re.DOTALL)
    return xml_bytes

def fill(data):
    narrative   = str(data.get('narrative', '') or '')
    event_date  = fmt_date(data.get('eventDate', ''))
    today_str   = fmt_date(data.get('today', ''))
    device      = str(data.get('deviceName', '') or '')
    lot         = str(data.get('lotNumber', '') or '')
    hospital    = str(data.get('hospitalId', '') or '')
    hosp_phone  = str(data.get('hospitalPhone', '') or '')
    event_id    = str(data.get('eventId', '') or '')
    event_type  = str(data.get('eventType', '') or '')
    reported    = bool(data.get('reportedToFDA', False))
    description = str(data.get('description', '') or '')
    serial      = str(data.get('serialNumber', '') or '')
    expiry      = fmt_date(data.get('expiryDate', ''))
    proc_date   = fmt_date(data.get('procedureDate', ''))
    model       = str(data.get('modelNum', '') or '')
    udi         = str(data.get('udiDI', '') or '')

    # Manufacturer on one line: Name | Address
    mfr_raw     = str(data.get('manufacturerId', '') or '')
    manufacturer = ' | '.join(l.strip() for l in mfr_raw.splitlines() if l.strip())

    b5 = narrative
    if description and description not in b5:
        b5 = (b5 + '\n\nOriginal event description: ' + description).strip()

    reader = PdfReader(TEMPLATE)
    if reader.is_encrypted:
        reader.decrypt('')

    writer = PdfWriter()
    writer.append(reader)

    # ── ACROFORM layer — fills browser PDF viewers ────────────────
    # Page 1 — A+B
    p1 = {
        'topmostSubform[0].Page1[0].dateAdvEvent[0]': event_date,
        'topmostSubform[0].Page1[0].dateReport[0]':   today_str,
        'topmostSubform[0].Page1[0].ufNum[0]':        event_id,
        'topmostSubform[0].Page1[0].advEvDesc[0]':    b5[:2000],
    }
    writer.update_page_form_field_values(writer.pages[0], p1, auto_regenerate=False)

    # Page 2 — B5 continuation
    if len(b5) > 2000:
        writer.update_page_form_field_values(writer.pages[1], {
            'topmostSubform[0].Page2[0].advEvDescribe[0]': b5[2000:4000],
        }, auto_regenerate=False)

    # Page 6 — D. Suspect Medical Device
    p6 = {
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].brandName[0]':    device,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].commonName[0]':   device,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].lotNum[0]':       lot,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].manuNameAddr[0]': manufacturer,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].modelNum[0]':     model,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].expDate[0]':      expiry,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].serNum[0]':       serial,
        'topmostSubform[0].Page6[0].Artifact[0].#subform[0].Artifact[0].udi[0]':          udi,
    }
    writer.update_page_form_field_values(writer.pages[5], p6, auto_regenerate=False)

    # Page 7 — D cont + E
    p7 = {
        'topmostSubform[0].Page7[0].Artifact[0].#subform[0].implantDate[0]': proc_date or event_date,
    }
    writer.update_page_form_field_values(writer.pages[6], p7, auto_regenerate=False)

    # Page 8 — F. User Facility
    p8 = {
        'topmostSubform[0].Page8[0].Artifact[0].#subform[0].Artifact[0].facilityNAddr[0]': hospital,
        'topmostSubform[0].Page8[0].Artifact[0].#subform[0].Artifact[0].reportNum[0]':     event_id,
        'topmostSubform[0].Page8[0].Artifact[0].#subform[0].userAwareDate[0]':             event_date,
        'topmostSubform[0].Page8[0].Artifact[0].#subform[0].Artifact[0].facPhone[0]':      hosp_phone,
    }
    writer.update_page_form_field_values(writer.pages[7], p8, auto_regenerate=False)

    # ── XFA layer — fills Adobe Acrobat ───────────────────────────
    xfa = reader.trailer['/Root']['/AcroForm']['/XFA']
    xml = xfa[7].get_data()

    xml = sv(xml, 'dateAdvEvent',   event_date)
    xml = sv(xml, 'dateReport',     today_str)
    xml = sv(xml, 'ufNum',          event_id)
    xml = sv(xml, 'advEvDesc',      b5[:2000])
    xml = sv(xml, 'advEvDescribe',  b5[2000:4000] if len(b5) > 2000 else '')
    xml = sv(xml, 'brandName',      device)
    xml = sv(xml, 'commonName',     device)
    xml = sv(xml, 'lotNum',         lot)
    xml = sv(xml, 'manuNameAddr',   manufacturer)
    xml = sv(xml, 'modelNum',       model)
    xml = sv(xml, 'expDate',        expiry)
    xml = sv(xml, 'serNum',         serial)
    xml = sv(xml, 'udi',            udi)
    xml = sv(xml, 'implantDate',    proc_date or event_date)
    xml = sv(xml, 'facilityNAddr',  hospital)
    xml = sv(xml, 'reportNum',      event_id)
    xml = sv(xml, 'userAwareDate',  event_date)
    xml = sv(xml, 'facPhone',       hosp_phone)

    # Checkboxes — XFA uses 1/0 or On/Off
    xml = sv(xml, 'prodProblem', '1' if event_type == 'malfunction' else '0')
    xml = sv(xml, 'adverse',     '0' if event_type == 'malfunction' else '1')
    xml = sv(xml, 'death',       '1' if event_type == 'death' else '0')
    xml = sv(xml, 'disability',  '1' if event_type == 'serious_injury' else '0')
    xml = sv(xml, 'reportFDAY',  '1' if reported else '0')
    xml = sv(xml, 'reportFDAN',  '0' if reported else '1')
    xml = sv(xml, 'userFac',     '1')
    xml = sv(xml, 'reptInitial', '1')
    xml = sv(xml, 'reptFDAY',    '1' if reported else '0')
    xml = sv(xml, 'reptFDAN',    '0' if reported else '1')
    if reported:
        xml = sv(xml, 'reportSentDate', today_str)
    if event_type == 'death':
        xml = sv(xml, 'eventDeath', 'On')
    elif event_type == 'serious_injury':
        xml = sv(xml, 'eventSInj', 'On')
    elif event_type == 'malfunction':
        xml = sv(xml, 'eventMal', 'On')

    # Write modified XFA back
    w_xfa  = writer._root_object['/AcroForm']['/XFA']
    idnum  = w_xfa[7].indirect_reference.idnum
    orig   = writer._objects[idnum - 1]
    new_obj = copy.copy(orig)
    new_obj._data = zlib.compress(xml)
    writer._objects[idnum - 1] = new_obj

    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()

if __name__ == '__main__':
    data = json.loads(sys.stdin.buffer.read().decode('utf-8'))
    sys.stdout.buffer.write(fill(data))
