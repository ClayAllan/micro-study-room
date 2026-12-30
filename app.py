"""微机自习室 · Only the Streamlit server accesses the private record repository."""
from pathlib import Path
import hashlib
import hmac
import json
import os
import re
import time
import streamlit as st
from streamlit.components.v1 import declare_component
from study_store import Store, CliStore, MemoryStore

ROOT = Path(__file__).resolve().parent
REPO = 'ClayAllan/micro-study'
LOCAL = os.getenv('MICRO_ROOM_MODE') == 'desktop'
DEMO = os.getenv('MICRO_ROOM_MODE') == 'test'

st.set_page_config(page_title='微机自习室', page_icon='📖', layout='wide', initial_sidebar_state='collapsed')
st.markdown("""<style>
header[data-testid="stHeader"],#MainMenu,footer {display:none}
.stApp,.stMain {background:#f7f5eb}
.stMainBlockContainer,div.block-container {padding:0!important;max-width:none!important}
[data-testid="stVerticalBlock"]{gap:0}
iframe[title*="study_room"] {display:block;border:0;width:100%;height:100dvh!important}
</style>""", unsafe_allow_html=True)


@st.cache_resource
def assets():
    bank = json.loads((ROOT/'bank.json').read_text('utf8'))
    desk = (ROOT/'frontend'/'desk.svg').read_text('utf8')
    room = declare_component('study_room', path=str(ROOT/'frontend'))
    return room, bank, desk


@st.cache_resource
def backend():
    if LOCAL:
        return CliStore(REPO, bank)
    if DEMO:
        return MemoryStore(bank)
    try:
        token = st.secrets['STUDY_TOKEN']
    except (KeyError, FileNotFoundError):
        return None
    return Store(REPO, token, bank) if token else None


@st.cache_data(ttl=90, show_spinner=False)
def device_hash():
    if DEMO:
        return hashlib.sha256(os.environ['MICRO_TEST_DEVICE'].encode()).hexdigest()
    return backend().pairing_digest()


def request(msg):
    key = msg.get('key')
    if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}',key):
        return {'denied':True}
    store = backend()
    if store is None:
        return {'unavailable':True}
    digest = hashlib.sha256(key.encode()).hexdigest()
    if not hmac.compare_digest(digest, device_hash()):
        return {'denied':True}
    op, payload = msg.get('op'), msg.get('payload')
    if op == 'pair':
        return {'ok': True}
    if op == 'sync':
        return store.sync(payload)
    if op == 'export' and isinstance(payload,dict):
        after=payload.get('after')
        if type(after) is int and after>=0:
            return store.export(after)
    return {'invalid':True}


room, bank, desk = assets()
if LOCAL:
    from desktop import bootstrap
    bootstrap(st)
msg = st.session_state.get('study_ui')
if isinstance(msg,dict) and isinstance(msg.get('id'),str) and len(msg['id'])<=48:
    if msg['id'] != st.session_state.get('reply',{}).get('id'):
        try:
            data = request(msg)
        except Exception:
            data = {'unavailable':True}
        st.session_state.reply={'id':msg['id'],'data':data}
room(key='study_ui', bank=bank, desk=desk,
     initial_key=st.session_state.get('local_key','') if LOCAL else '',
     reply=st.session_state.get('reply'), default=None)
