"""Local-only pairing bootstrap. The cloud app never loads the desktop keyring."""
import hmac
import os

def bootstrap(st):
    nonce = os.environ.get("MICRO_ROOM_LAUNCH")
    if nonce and hmac.compare_digest(st.query_params.get("open",""),nonce):
        import keyring
        key = keyring.get_password("micro-study-room.ClayAllan","pairing")
        if key:
            st.session_state.local_key = key
        st.query_params.clear()
        os.environ.pop("MICRO_ROOM_LAUNCH",None)
