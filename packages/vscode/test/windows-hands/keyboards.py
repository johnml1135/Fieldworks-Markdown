"""The keyboards of the hand test; read by the runner that types and by the jobs that plan and join."""
US = '00000409'

# name: (input method, keys as US key positions, the text they give)
KEYBOARDS = {
    'polish-altgr': ('00000415', ['AltGr+s', 'AltGr+z', 'AltGr+c', 'AltGr+x', 'AltGr+a', 'AltGr+e', 'AltGr+u'], 'śżćźąę€'),
    'polish-leftctrlalt': ('00000415', ['Ctrl+Alt+a', 'Ctrl+Alt+s', 'Ctrl+Alt+z'], 'ąśż'),
    'german': ('00000407', ['AltGr+q', 'AltGr+e', 'AltGr+7', 'AltGr+8', 'AltGr+9', 'AltGr+0', '=', 'e', '`', 'a'], '@€{[]}éâ'),
    'us-international': ('00020409', ["'", 'e', 'Shift+\'', 'u', '`', 'a', 'Shift+6', 'o', 'AltGr+s', 'AltGr+n', 'AltGr+5'], 'éüàôßñ€'),
    'hebrew': ('0000040d', ['a', 's', 'd', 'f'], 'שדגכ'),
    'keyman-khmer-angkor': ('Khmer Angkor', ['x', 'j', 'm', 'Shift+e', 'r'], 'ខ្មែរ'),
    'keyman-eurolatin': ('EuroLatin (SIL)', ['=', 'n', 'a', '\\', 'e', "'", 'e'], 'ŋæé'),
    'keyman-ipa': ('IPA (SIL)', ['n', 'Shift+.', 's', '=', 'a', '=', 'b', 'Shift+.'], 'ŋʃɑɓ'),
}

# The package in pins.json that a Keyman keyboard needs.
KEYMAN = {'keyman-khmer-angkor': 'khmer_angkor', 'keyman-eurolatin': 'sil_euro_latin', 'keyman-ipa': 'sil_ipa'}
SHORTCUT_KEYBOARDS = ('us', 'polish-altgr', 'hebrew', 'keyman-khmer-angkor')
