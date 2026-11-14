"""Who with power or inside knowledge bought or sold what, from official disclosures.

Read live from the official sources, kept in memory only while the app runs
(nothing is written to disk):
  house.py   US House of Representatives: Periodic Transaction Reports (STOCK Act)
  uk.py      UK House of Commons: Register of Members' Financial Interests (shareholdings)
  insiders.py  company insiders and large holders (SEC Form 4 when a contact is set; Yahoo otherwise)
"""
