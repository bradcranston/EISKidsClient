"""
Generate the paste-ready FileMaker snippets for client / service active-inactive status.

    python3 gen_status_snippets.py

Same rules as EISKidsSessionNote/filemaker-revisions/gen_revision_snippets.py: no XML
comments in a snippet, one script per file, references resolve by NAME on paste (new
fields use id="0"), step ids are the step type. Existing ids come from the 2026-10-02 DDR.

Why the statuses live on Client and not on ClientUser: rClient Syncing and
Manage: Client "save" both delete every ClientUser row for a client and recreate it,
so a flag on ClientUser would be wiped on every sync.
"""
import os
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

OUT = os.path.dirname(os.path.abspath(__file__))

# --------------------------------------------------------------------------
# Step builders
# --------------------------------------------------------------------------

def cdata(c):
    assert "]]>" not in c
    return f"<![CDATA[{c}]]>"

def step(sid, name, inner="", enable=True):
    return (f'<Step enable="{"True" if enable else "False"}" id="{sid}" name="{name}">'
            f'<DisableStepCollapsed state="False"/>{inner}</Step>')

def comment(t=""):
    return step(89, "# (comment)", f'<Restore state="False"/><Text>{escape(t)}</Text>')

def blank():
    return step(89, "# (comment)", '<Restore state="False"/>')

def error_capture(on=True):
    return step(86, "Set Error Capture", f'<Set state="{on}"/>')

def allow_abort(on=False):
    return step(85, "Allow User Abort", f'<Set state="{on}"/>')

def setvar(name, calc):
    return step(141, "Set Variable",
                f"<Value><Calculation>{cdata(calc)}</Calculation></Value>"
                f"<Repetition><Calculation>{cdata('1')}</Calculation></Repetition>"
                f"<Name>{name}</Name>")

# Existing Client field ids (DDR 2026-10-02). New fields use id 0.
CF = {"__ID": 1, "xuserIds": 47}

def fref(table, name):
    fid = CF.get(name, 0) if table == "Client" else 0
    return f'<Field table="{table}" id="{fid}" name="{escape(name)}"/>'

def setfield(table, name, calc):
    return step(76, "Set Field", f"<Calculation>{cdata(calc)}</Calculation>{fref(table, name)}")

def if_(c):
    return step(68, "If", f'<Restore state="False"/><Calculation>{cdata(c)}</Calculation>')

def elseif(c):
    return step(125, "Else If", f'<Restore state="False"/><Calculation>{cdata(c)}</Calculation>')

def else_():
    return step(69, "Else", '<Restore state="False"/>')

def endif():
    return step(70, "End If")

def commit():
    return ('<Step enable="True" id="75" name="Commit Records/Requests">'
            '<NoInteract state="True"/><Option state="False"/><ESSForceCommit state="False"/>'
            '<DisableStepCollapsed state="False"/></Step>')

def newwindow_card(layout_id, layout):
    # Same window Manage: Client opens for save/delete
    return step(122, "New Window",
                '<LayoutDestination value="SelectedLayout"/>'
                '<DistanceFromTop><Calculation><![CDATA[0]]></Calculation></DistanceFromTop>'
                '<NewWndStyles DimParentWindow="No" Toolbars="No" MenuBar="No" Style="Card" '
                'Close="Yes" Minimize="No" Maximize="No" Resize="No" Styles="3221291024"/>'
                f'<Layout id="{layout_id}" name="{layout}"/>')

def closewindow():
    return step(121, "Close Window",
                '<LimitToWindowsOfCurrentFile state="True"/><Window value="Current"/>')

def pjs(fn, param):
    return step(175, "Perform JavaScript in Web Viewer",
                f'<ObjectName><Calculation>{cdata(chr(34) + "web" + chr(34))}</Calculation></ObjectName>'
                f'<FunctionName><Calculation>{cdata(chr(34) + fn + chr(34))}</Calculation></FunctionName>'
                f'<Parameters Count="1"><P><Calculation>{cdata(param)}</Calculation></P></Parameters>')

def gotoobject_web():
    return step(145, "Go to Object",
                f'<ObjectName><Calculation>{cdata(chr(34) + "web" + chr(34))}</Calculation></ObjectName>'
                f'<Repetition><Calculation>{cdata("1")}</Calculation></Repetition>')

def perform_find(table, field, text):
    return step(28, "Perform Find",
                '<Restore state="True"/><Query><RequestRow operation="Include">'
                f"<Criteria>{fref(table, field)}<Text>{escape(text)}</Text></Criteria>"
                "</RequestRow></Query>")

# --------------------------------------------------------------------------
# Writers + validation
# --------------------------------------------------------------------------

written = []

def write_steps(filename, steps):
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<fmxmlsnippet type="FMObjectList">\n'
           + "\n".join(steps) + "\n</fmxmlsnippet>\n")
    root = ET.fromstring(xml.split("\n", 1)[1])
    depth = 0
    for s in root.findall("Step"):
        n = s.get("name")
        if n == "End If":
            depth -= 1
        assert depth >= 0, f"{filename}: unbalanced at {n}"
        if n == "If":
            depth += 1
    assert depth == 0, f"{filename}: unbalanced If (depth {depth})"
    with open(os.path.join(OUT, filename), "w", encoding="utf-8") as f:
        f.write(xml)
    written.append((filename, len(root.findall("Step"))))

def field_xml(name, dtype="Text", comment_text=""):
    return (f'<Field id="0" dataType="{dtype}" fieldType="Normal" name="{name}">'
            f"<Comment>{escape(comment_text)}</Comment>"
            '<AutoEnter allowEditing="True" constant="False" furigana="False" lookup="False" calculation="False">'
            "<ConstantData/></AutoEnter>"
            '<Validation messageCalc="False" message="False" maxLength="False" valuelist="False" '
            'calculation="False" alwaysValidateCalculation="False" type="OnlyDuringDataEntry">'
            '<NotEmpty value="False"/><Unique value="False"/><Existing value="False"/>'
            '<StrictValidation value="False"/></Validation>'
            '<Storage autoIndex="True" index="None" indexLanguage="English" global="False" maxRepetition="1"/>'
            "</Field>")

def write_fields(filename, fields):
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n<fmxmlsnippet type="FMObjectList">\n'
           + "\n".join(field_xml(*f) for f in fields) + "\n</fmxmlsnippet>\n")
    ET.fromstring(xml.split("\n", 1)[1])
    with open(os.path.join(OUT, filename), "w", encoding="utf-8") as f:
        f.write(xml)
    written.append((filename, len(fields)))

def write_text(filename, text):
    with open(os.path.join(OUT, filename), "w", encoding="utf-8") as f:
        f.write(text)
    written.append((filename, 0))

# ==========================================================================
# Shared calculations
# ==========================================================================

# A service is "<staffId>|<method>", falling back to methodAbbr when method is
# empty (rows typed in on the Client page have no method). ClientUser::asJSON
# sends the same key to the page as "serviceKey".
def service_keys_calc(client_id):
    return (
        'Let ( [\n'
        f'  ~rows = ExecuteSQL ( "SELECT \\"userId\\", \\"method\\", \\"methodAbbr\\" FROM \\"ClientUser\\" WHERE \\"client_Id\\" = ?" ; Char ( 9 ) ; "" ; {client_id} ) ;\n'
        '  ~rows = If ( Left ( ~rows ; 1 ) = "?" ; "" ; ~rows )\n'
        '] ;\n'
        '  While ( [ ~i = 0 ; ~n = ValueCount ( ~rows ) ; ~out = "" ] ; ~i < ~n ; [\n'
        '    ~i = ~i + 1 ;\n'
        '    ~f = Substitute ( GetValue ( ~rows ; ~i ) ; Char ( 9 ) ; ¶ ) ;\n'
        '    ~id = GetValue ( ~f ; 1 ) ;\n'
        '    ~out = If ( IsEmpty ( ~id ) ; ~out ; List ( ~out ; ~id & "|" & If ( IsEmpty ( GetValue ( ~f ; 2 ) ) ; GetValue ( ~f ; 3 ) ; GetValue ( ~f ; 2 ) ) ) )\n'
        '  ] ; ~out )\n'
        ')'
    )

# xuserIds drives record-level access on Client for every non-admin privilege set
# ( FilterValues ( xuserIds ; UserAccount::gLoggedIn ) ). An inactive child gets
# no ids; otherwise only staff with a service that is not in inactiveServices.
XUSERIDS_CALC = (
    'Let ( [\n'
    '  ~inactive = Client::inactiveServices ;\n'
    '  ~rows = ExecuteSQL ( "SELECT \\"userId\\", \\"method\\", \\"methodAbbr\\" FROM \\"ClientUser\\" WHERE \\"client_Id\\" = ?" ; Char ( 9 ) ; "" ; Client::__ID ) ;\n'
    '  ~rows = If ( Left ( ~rows ; 1 ) = "?" ; "" ; ~rows )\n'
    '] ;\n'
    '  If ( Client::status = "Inactive" ; "" ;\n'
    '    While ( [ ~i = 0 ; ~n = ValueCount ( ~rows ) ; ~out = "" ] ; ~i < ~n ; [\n'
    '      ~i = ~i + 1 ;\n'
    '      ~f = Substitute ( GetValue ( ~rows ; ~i ) ; Char ( 9 ) ; ¶ ) ;\n'
    '      ~id = GetValue ( ~f ; 1 ) ;\n'
    '      ~key = ~id & "|" & If ( IsEmpty ( GetValue ( ~f ; 2 ) ) ; GetValue ( ~f ; 3 ) ; GetValue ( ~f ; 2 ) ) ;\n'
    '      ~out = If ( IsEmpty ( ~id ) or not IsEmpty ( FilterValues ( ~inactive ; ~key ) ) ; ~out ; List ( ~out ; ~id ) )\n'
    '    ] ; ~out )\n'
    '  )\n'
    ')'
)

# ==========================================================================
# 01 - New Client fields
# ==========================================================================

CLIENT_NEW_FIELDS = [
    ("status", "Text", "Active / Inactive. Empty means Active. Inactive: only admins can see the child (xuserIds is emptied). Set by Client: Set Status."),
    ("inactiveServices", "Text", "One line per inactive service, <staffId>|<method>. That staff member is left out of xuserIds. Set by Client: Set Status - kept here because the rClient sync recreates ClientUser rows."),
    ("statusLog", "Text", "Status change history, newest first: timestamp | account | what changed. Written by Client: Set Status."),
]
write_fields("01-Client-status-fields.fmxmlsnippet.xml", CLIENT_NEW_FIELDS)

# ==========================================================================
# 02 - New script: Client: Set Status   (Run script with full access: ON)
# ==========================================================================

ME_ROLES = ('Let ( [ ~r = ExecuteSQL ( "SELECT \\"role\\" FROM \\"UserAccount\\" WHERE \\"username\\" = ?" ; "" ; "" ; Get ( AccountName ) ) ; '
            '~l = JSONListValues ( ~r ; "" ) ] ; If ( Left ( ~l ; 1 ) = "?" ; ~r ; ~l ) )')
ME_STAFF = ('Let ( ~s = ExecuteSQL ( "SELECT \\"staffId\\" FROM \\"UserAccount\\" WHERE \\"username\\" = ?" ; "" ; "" ; Get ( AccountName ) ) ; '
            'If ( Left ( ~s ; 1 ) = "?" or ValueCount ( ~s ) <> 1 ; "" ; GetValue ( ~s ; 1 ) ) )')
REMOVE_KEY = ('While ( [ ~i = 0 ; ~n = ValueCount ( Client::inactiveServices ) ; ~out = "" ] ; ~i < ~n ; [ ~i = ~i + 1 ; '
              '~v = GetValue ( Client::inactiveServices ; ~i ) ; '
              '~out = If ( IsEmpty ( ~v ) or Exact ( ~v ; $serviceKey ) ; ~out ; List ( ~out ; ~v ) ) ] ; ~out )')

set_status = [
    comment("Description: Mark a child, or one service on a child, Active or Inactive. Called from the Client page."),
    comment("Param: { mode: \"service\" | \"client\", clientId, serviceKey (service mode), status: \"Active\" | \"Inactive\" }"),
    comment("Rules: admins can change anything. Anyone else can only mark their OWN service Inactive. Only admins reactivate."),
    comment("When the last active service goes Inactive the child goes Inactive too. Reactivating a service reactivates the child."),
    comment("Runs with full access so the caller can still write the record after taking themselves out of xuserIds. Get ( AccountPrivilegeSetName ) is [Full Access] here, so the caller is identified from UserAccount::username = Get ( AccountName ), same as Manage: UserAccount."),
    comment("Calls clientStatusUpdated in the web viewer with { ok, clientId, visible, message }."),
    comment("#####################"),
    comment("Creation Date: 10/21/26  By: bc"),
    comment("#####################"),
    blank(),
    error_capture(True),
    allow_abort(False),
    blank(),
    comment("------------------------------  Set Variables  ------------------------------"),
    setvar("$param", "Get ( ScriptParameter )"),
    setvar("$mode", 'JSONGetElement ( $param ; "mode" )'),
    setvar("$id", 'JSONGetElement ( $param ; "clientId" )'),
    setvar("$serviceKey", 'JSONGetElement ( $param ; "serviceKey" )'),
    setvar("$newStatus", 'If ( JSONGetElement ( $param ; "status" ) = "Inactive" ; "Inactive" ; "Active" )'),
    setvar("$meRoles", ME_ROLES),
    comment("The FileMaker \"Admin\" account has no UserAccount row; keep it able to do everything."),
    setvar("$isAdmin", 'not IsEmpty ( FilterValues ( $meRoles ; "Admin" ) ) or Exact ( Get ( AccountName ) ; "Admin" )'),
    setvar("$meStaffId", ME_STAFF),
    setvar("$ok", "False"),
    setvar("$visible", "False"),
    setvar("$message", '""'),
    setvar("$log", '""'),
    blank(),
    newwindow_card(9, "Client - Processing"),
    perform_find("Client", "__ID", "$id"),
    setvar("$findError", "Get ( LastError )"),
    blank(),
    if_('IsEmpty ( $id ) or $findError <> 0 or Get ( FoundCount ) <> 1'),
    setvar("$message", '"This child\'s record could not be found."'),
    blank(),
    elseif('$mode = "service"'),
    setvar("$keys", service_keys_calc("$id")),
    setvar("$ownerStaffId", 'GetValue ( Substitute ( $serviceKey ; "|" ; ¶ ) ; 1 )'),
    if_('IsEmpty ( $serviceKey ) or IsEmpty ( FilterValues ( $keys ; $serviceKey ) )'),
    setvar("$message", '"That service is no longer on this child\'s record. Reopen the child and try again."'),
    elseif('not $isAdmin and $newStatus = "Active"'),
    setvar("$message", '"Only an admin can reactivate a service."'),
    elseif('not $isAdmin and ( IsEmpty ( $meStaffId ) or not Exact ( $ownerStaffId ; $meStaffId ) )'),
    setvar("$message", '"You can only mark your own service inactive."'),
    else_(),
    setvar("$inactive", REMOVE_KEY),
    if_('$newStatus = "Inactive"'),
    setvar("$inactive", "List ( $inactive ; $serviceKey )"),
    endif(),
    setfield("Client", "inactiveServices", "$inactive"),
    setvar("$log", '"Service " & $serviceKey & " marked " & $newStatus'),
    comment("Roll up: no active services left means the child is inactive; bringing a service back means the child is active."),
    if_('$newStatus = "Inactive" and ValueCount ( FilterValues ( $keys ; $inactive ) ) = ValueCount ( $keys ) and Client::status <> "Inactive"'),
    setfield("Client", "status", '"Inactive"'),
    setvar("$log", '$log & "; no active services left, child marked Inactive"'),
    elseif('$newStatus = "Active" and Client::status = "Inactive"'),
    setfield("Client", "status", '"Active"'),
    setvar("$log", '$log & "; child marked Active"'),
    endif(),
    setvar("$ok", "True"),
    endif(),
    blank(),
    elseif('$mode = "client"'),
    if_("not $isAdmin"),
    setvar("$message", '"Only an admin can change a child\'s status."'),
    else_(),
    setfield("Client", "status", "$newStatus"),
    setvar("$log", '"Child marked " & $newStatus'),
    setvar("$ok", "True"),
    comment("A child made Active with every service still Inactive is visible to nobody but admins - say so."),
    setvar("$keys", service_keys_calc("$id")),
    if_('$newStatus = "Active" and ValueCount ( $keys ) > 0 and ValueCount ( FilterValues ( $keys ; Client::inactiveServices ) ) = ValueCount ( $keys )'),
    setvar("$message", '"The child is Active again, but all of their services are still inactive, so no interventionist can see them yet. Reactivate the services that should continue."'),
    endif(),
    endif(),
    blank(),
    else_(),
    setvar("$message", '"Unknown status request."'),
    endif(),
    blank(),
    if_("$ok"),
    setfield("Client", "statusLog",
             'List ( GetAsText ( Get ( CurrentTimestamp ) ) & " | " & Get ( AccountName ) & " | " & $log ; Client::statusLog )'),
    comment("Rebuild who can see this child now, rather than waiting for Update Records For Security."),
    setfield("Client", "xuserIds", XUSERIDS_CALC),
    commit(),
    setvar("$commitError", "Get ( LastError )"),
    if_("$commitError <> 0"),
    setvar("$ok", "False"),
    setvar("$message", '"The change could not be saved (FileMaker error " & $commitError & "). Try again, or ask an admin."'),
    else_(),
    setvar("$visible", "$isAdmin or not IsEmpty ( FilterValues ( Client::xuserIds ; $meStaffId ) )"),
    endif(),
    endif(),
    blank(),
    closewindow(),
    blank(),
    setvar("$result",
           'JSONSetElement ( "" ; [ "ok" ; $ok ; JSONBoolean ] ; [ "clientId" ; $id ; JSONString ] ; '
           '[ "visible" ; $visible ; JSONBoolean ] ; [ "message" ; $message ; JSONString ] )'),
    pjs("clientStatusUpdated", "$result"),
    gotoobject_web(),
    comment("END Client: Set Status"),
]
write_steps("02-Script-Client-Set-Status.fmxmlsnippet.xml", set_status)

# ==========================================================================
# 03 - Update Records For Security: leave inactive children / services out
# ==========================================================================

write_steps("03-Steps-UpdateRecordsForSecurity-ids.fmxmlsnippet.xml", [
    comment("10/21/26: Inactive children get no ids (admins only); inactive services are left out. Replaces Set Variable [ $ids ; List ( Client.ClientUser::userId ) ]."),
    setvar("$ids", XUSERIDS_CALC),
])

# ==========================================================================
# 04 - Calculation and script edits made by hand (text, not a snippet)
# ==========================================================================

write_text("04-hand-edits.txt", f"""Hand edits for client / service status (10/21/26)
=================================================

A. Client::asJSON - add these two lines before the closing ")":

;["status"; Client::status ;JSONString]
;["inactiveServices"; Client::inactiveServices ;JSONString]


B. Client::asJSONSearch - add this line before the closing ")":

;["status"; Client::status ;JSONString]


C. ClientUser::asJSON - add this line before the closing ")":

;["serviceKey"; If ( IsEmpty ( ClientUser::userId ) ; "" ; ClientUser::userId & "|" & If ( IsEmpty ( ClientUser::method ) ; ClientUser::methodAbbr ; ClientUser::method ) ) ;JSONString]


D. Manage: Client, "save" branch - stop the page's save from writing the status fields.
   Change the calculation of

     If [ $input ≠ "id" and $input ≠ "mode" and $input ≠ "clientUser" ]

   to

     $input ≠ "id" and $input ≠ "mode" and $input ≠ "clientUser" and $input ≠ "status" and $input ≠ "inactiveServices" and $input ≠ "statusLog"


For reference - the xuserIds rebuild used in snippets 02 and 03:

{XUSERIDS_CALC}
""")

# ==========================================================================
# Deleted clients (10/22/26)
#
# Deleting a client in FileMaker used to be undone by the next rClient sync:
# rClient Syncing finds clients by rClientId and creates any it can't find.
# Manage: Client "delete" now logs the rClientId in DeletedClient, and the
# sync skips those. Deleting the DeletedClient row lets the client come back.
# ==========================================================================

def loop():
    return step(71, "Loop", '<Restore state="False"/><FlushType value="Always"/>')

def exitloopif(c):
    return step(72, "Exit Loop If", f"<Calculation>{cdata(c)}</Calculation>")

def endloop():
    return step(73, "End Loop")

def goto_next_exit_after_last():
    return ('<Step enable="True" id="16" name="Go to Record/Request/Page">'
            '<NoInteract state="True"/><Exit state="True"/><DisableStepCollapsed state="False"/>'
            '<RowPageLocation value="Next"/></Step>')

def gotolayout(name):
    # New layout: id 0, resolves by name on paste
    return step(6, "Go to Layout",
                f'<LayoutDestination value="SelectedLayout"/><Layout id="0" name="{escape(name)}"/>')

def newrecord():
    return step(7, "New Record/Request")

def deleterecord():
    return step(9, "Delete Record/Request", '<NoInteract state="True"/>')

def setfield_dc(name, calc):
    return step(76, "Set Field",
                f'<Calculation>{cdata(calc)}</Calculation><Field table="DeletedClient" id="0" name="{escape(name)}"/>')

def write_steps_loops(filename, steps):
    write_steps(filename, steps)
    root = ET.parse(os.path.join(OUT, filename)).getroot()
    depth = 0
    for s in root.findall("Step"):
        n = s.get("name")
        if n == "End Loop":
            depth -= 1
        assert depth >= 0, f"{filename}: unbalanced Loop at {n}"
        if n == "Loop":
            depth += 1
    assert depth == 0, f"{filename}: unbalanced Loop (depth {depth})"

# 05 - fields for the new DeletedClient table
DELETED_CLIENT_FIELDS = [
    ("rClientId", "Text", "rClient NCLISID of the deleted client. rClient Syncing skips any rClient record listed here. Delete this row to let the client sync back in."),
    ("clientId", "Text", "rClient client ID (Client::clientId) at the time of the delete, for reference."),
    ("firstName", "Text", "Client first name at the time of the delete."),
    ("lastName", "Text", "Client last name at the time of the delete."),
    ("client_Id", "Text", "The deleted Client::__ID."),
    ("deletedTS", "TimeStamp", "When the client was deleted in FileMaker."),
    ("deletedBy", "Text", "Account that deleted the client."),
]
write_fields("05-DeletedClient-table-fields.fmxmlsnippet.xml", DELETED_CLIENT_FIELDS)

# 06 - Manage: Client "delete": log rClient clients before the record goes.
# Replaces If [ not Get ( LastError ) ] / Delete Record/Request / End If.
write_steps("06-Steps-ManageClient-delete-log.fmxmlsnippet.xml", [
    if_("not Get ( LastError )"),
    comment("10/22/26: Log a client that came from rClient in DeletedClient, so rClient Syncing doesn't recreate it. Clients made by hand in FileMaker have no rClientId and aren't logged."),
    setvar("$deleted",
           'JSONSetElement ( "" ; [ "rClientId" ; GetAsText ( Client::rClientId ) ; JSONString ] ; '
           '[ "clientId" ; Client::clientId ; JSONString ] ; [ "firstName" ; Client::firstName ; JSONString ] ; '
           '[ "lastName" ; Client::lastName ; JSONString ] ; [ "client_Id" ; Client::__ID ; JSONString ] )'),
    deleterecord(),
    setvar("$deleteError", "Get ( LastError )"),
    if_('$deleteError = 0 and not IsEmpty ( JSONGetElement ( $deleted ; "rClientId" ) )'),
    gotolayout("DeletedClient"),
    newrecord(),
    setfield_dc("rClientId", 'JSONGetElement ( $deleted ; "rClientId" )'),
    setfield_dc("clientId", 'JSONGetElement ( $deleted ; "clientId" )'),
    setfield_dc("firstName", 'JSONGetElement ( $deleted ; "firstName" )'),
    setfield_dc("lastName", 'JSONGetElement ( $deleted ; "lastName" )'),
    setfield_dc("client_Id", 'JSONGetElement ( $deleted ; "client_Id" )'),
    setfield_dc("deletedTS", "Get ( CurrentTimestamp )"),
    setfield_dc("deletedBy", "Get ( AccountName )"),
    commit(),
    endif(),
    endif(),
    comment("END delete + log"),
])

# 07 - rClient Syncing: skip deleted clients. Pasted as the first steps inside
# the sync Loop. FileMaker has no "continue", so step past any run of deleted
# records here; "Exit after last" only leaves the inner loop, so if the last
# record is deleted too, the Exit Loop If after it ends the sync loop.
DELETED_IDS = ('Let ( ~ids = ExecuteSQL ( "SELECT \\"rClientId\\" FROM \\"DeletedClient\\"" ; "" ; "" ) ; '
               'If ( Left ( ~ids ; 1 ) = "?" ; "" ; ~ids ) )')
IS_DELETED = 'not IsEmpty ( $deletedIds ) and not IsEmpty ( FilterValues ( $deletedIds ; GetAsText ( dbo.ClientDemographics::NCLISID ) ) )'

write_steps_loops("07-Steps-rClientSyncing-skip-deleted.fmxmlsnippet.xml", [
    comment("10/22/26: Skip clients an admin deleted in FileMaker (listed in DeletedClient), so the sync doesn't bring them back."),
    setvar("$deletedIds", DELETED_IDS),
    loop(),
    exitloopif(f"not ( {IS_DELETED} )"),
    goto_next_exit_after_last(),
    endloop(),
    comment("Still on a deleted client means the rest of the list was deleted clients - end the sync loop."),
    exitloopif(IS_DELETED),
    comment("END skip deleted clients"),
])

# 08 - rClient Syncing: replaces the 07 block (same place, first steps inside the
# sync Loop). Same skip-ahead loop, but it also skips anything that could reach
# the Test Client: a blank NCLISID (the "==$matchId" find would then match every
# client with an empty rClientId, which is where the Test Clients live), an
# rClient record named Test Client, and any NCLISID that is set as the rClientId
# of a Test Client in FileMaker. A skipped row is never found, edited, or has its
# ClientUser rows deleted.
SKIP_IDS = ('Let ( [ '
            '~del = ExecuteSQL ( "SELECT \\"rClientId\\" FROM \\"DeletedClient\\"" ; "" ; "" ) ; '
            '~test = ExecuteSQL ( "SELECT \\"rClientId\\" FROM \\"Client\\" WHERE LOWER ( TRIM ( \\"firstName\\" ) ) = \'test\' AND LOWER ( TRIM ( \\"lastName\\" ) ) = \'client\' AND \\"rClientId\\" IS NOT NULL" ; "" ; "" ) '
            '] ; List ( If ( Left ( ~del ; 1 ) = "?" ; "" ; ~del ) ; If ( Left ( ~test ; 1 ) = "?" ; "" ; ~test ) ) )')
IS_SKIPPED = ('Let ( ~id = GetAsText ( dbo.ClientDemographics::NCLISID ) ; '
              'IsEmpty ( ~id ) '
              'or not IsEmpty ( FilterValues ( $skipIds ; ~id ) ) '
              'or ( Trim ( dbo.ClientDemographics::CCLIFNAME ) = "Test" and Trim ( dbo.ClientDemographics::CCLILNAME ) = "Client" ) )')

write_steps_loops("08-Steps-rClientSyncing-skip-deleted-and-test.fmxmlsnippet.xml", [
    comment("10/26/26: Skip clients an admin deleted in FileMaker (listed in DeletedClient), and never touch the Test Client: skip a blank NCLISID, an rClient record named Test Client, and any NCLISID that belongs to a Test Client here."),
    setvar("$skipIds", SKIP_IDS),
    loop(),
    exitloopif(f"not ( {IS_SKIPPED} )"),
    goto_next_exit_after_last(),
    endloop(),
    comment("Still on a skipped record means the rest of the list was skipped - end the sync loop."),
    exitloopif(IS_SKIPPED),
    comment("END skip deleted and Test Client"),
])

# 09-15 - Test Client never goes out in an export (10/26/26). Each find snippet is a
# comment plus a full replacement Perform Find: the original requests, unchanged,
# plus two omit requests for Test Client notes. One matches the note's own copy of
# the client name; the other matches the linked Client record, in case the note's
# copy is stale. "==" is an exact, case-insensitive whole-field match. Field ids
# are from the 10/26/26 DDR.
SN = {"exported": 88, "status": 87, "sessionStatus": 58, "sessionDateCalc": 67,
      "payrollExported": 125, "voidedTS": 110, "voidReported": 112,
      "savedToKDrive": 94, "awaitingSupervisor": 115,
      "clientFirstName": 18, "clientLastName": 19}

def sn(name):
    return f'<Field table="SessionNote" id="{SN[name]}" name="{name}"/>'

def request(op, *criteria):
    return (f'<RequestRow operation="{op}">'
            + "".join(f"<Criteria>{f}<Text>{escape(t)}</Text></Criteria>" for f, t in criteria)
            + "</RequestRow>")

OMIT_TEST = [
    request("Exclude", (sn("clientFirstName"), "==Test"), (sn("clientLastName"), "==Client")),
    request("Exclude", ('<Field table="SessionNote.Client" id="9" name="firstName"/>', "==Test"),
                       ('<Field table="SessionNote.Client" id="10" name="lastName"/>', "==Client")),
]

def find_without_test(*requests):
    return step(28, "Perform Find",
                '<Restore state="True"/><Query>' + "".join(list(requests) + OMIT_TEST) + "</Query>")

TEST_NOTE = "10/26/26: the last two omit requests leave out Test Client notes, so they never go out in an export."

def write_find(filename, *requests):
    write_steps(filename, [comment(TEST_NOTE), find_without_test(*requests)])

write_find("09-ManageExport-billing-find.fmxmlsnippet.xml",
    request("Exclude", (sn("exported"), "1")),
    request("Exclude", (sn("status"), "draft")),
    request("Exclude", (sn("status"), "invalid")),
    request("Exclude", (sn("status"), "Void")))

PAYROLL = request("Include", (sn("sessionStatus"), "==H - Held"), (sn("sessionDateCalc"), "$dates"), (sn("status"), "==Final"))
write_find("10-ManageExport-payroll-newOnly-find.fmxmlsnippet.xml",
    PAYROLL, request("Exclude", (sn("payrollExported"), "1")))
write_find("11-ManageExport-payroll-all-find.fmxmlsnippet.xml", PAYROLL)

write_find("12-RevisionReport-range-find.fmxmlsnippet.xml",
    request("Include", (sn("status"), "==Void"), (sn("voidedTS"), "$range")))
write_find("13-RevisionReport-batch-find.fmxmlsnippet.xml",
    request("Include", (sn("status"), "==Void"), (sn("exported"), "1")),
    request("Exclude", (sn("voidReported"), "1")))

write_find("14-KDriveQueue-find.fmxmlsnippet.xml",
    request("Include", (sn("status"), "==Final")),
    request("Include", (sn("status"), "==Void")),
    request("Exclude", (sn("savedToKDrive"), "1")),
    request("Exclude", (sn("awaitingSupervisor"), "1")))

# 15 - "Server – Export Session Note PDF to K Drive" is the one script every K: drive
# route ends in (the queue, the client-side wrapper, One Time Kelly Export). Refuse
# a Test Client note there. Callers set savedToKDrive only when code = "OK".
IS_TEST_NOTE = ('( Trim ( SessionNote::clientFirstName ) = "Test" and Trim ( SessionNote::clientLastName ) = "Client" ) '
                'or ( Trim ( SessionNote.Client::firstName ) = "Test" and Trim ( SessionNote.Client::lastName ) = "Client" )')
TEST_RESULT = ('JSONSetElement ( "{}" ; [ "ok" ; 0 ; JSONBoolean ] ; [ "code" ; "TEST_CLIENT" ; JSONString ] ; '
               '[ "message" ; "Test Client notes are never exported to the K: drive." ; JSONString ] ; '
               '[ "id" ; SessionNote::__ID ; JSONString ] )')

def exitscript(c):
    return step(103, "Exit Script", f"<Calculation>{cdata(c)}</Calculation>")

write_steps("15-Steps-KDriveServer-skip-test-client.fmxmlsnippet.xml", [
    comment("10/26/26: Test Client notes never go to the K: drive."),
    if_(IS_TEST_NOTE),
    setvar("$result", TEST_RESULT),
    exitscript("$result"),
    endif(),
    comment("END skip Test Client"),
])

# 16 - rClient Syncing: update ClientUser rows in place (10/26/26). The sync used to
# delete every ClientUser row for the child and recreate them from CSTAJSON on every
# run. When a staff member had one of those rows on an offline iPad and edited it,
# MirrorSync brought the deleted row back next to the sync's new copy, which is how
# Sloan Baum and five others got duplicate auths. Now each rClient auth is matched to
# an existing row on staffId + service + start date and only changed fields are
# written. Rows rClient no longer lists (and extra copies of the same auth) are
# deleted at the end. Replaces everything from Perform Find [ ClientUser::client_Id ]
# through the inner End Loop, right after Go to Layout [ "ClientUser" ].
EXISTING_ROWS = ('Let ( ~r = ExecuteSQL ( "SELECT \\"__ID\\", \\"userId\\", \\"methodId\\", \\"dateStart\\" FROM \\"ClientUser\\" '
                 'WHERE \\"client_Id\\" = ? ORDER BY \\"zzCreationTimestamp\\"" ; Char ( 9 ) ; ¶ ; $clientIdFM ) ; '
                 'If ( Left ( ~r ; 1 ) = "?" ; "" ; ~r ) )')

# First existing row with the same key that this run hasn't already matched.
MATCH_ROW = (
    'Let ( ~key = $sCId & Char ( 9 ) & $methodId & Char ( 9 ) & $dateStart ;\n'
    '  While ( [ ~i = 0 ; ~n = ValueCount ( $existing ) ; ~out = "" ] ; ~i < ~n and IsEmpty ( ~out ) ; [\n'
    '    ~i = ~i + 1 ;\n'
    '    ~row = GetValue ( $existing ; ~i ) ;\n'
    '    ~tab = Position ( ~row ; Char ( 9 ) ; 1 ; 1 ) ;\n'
    '    ~id = Left ( ~row ; ~tab - 1 ) ;\n'
    '    ~out = If ( Exact ( Middle ( ~row ; ~tab + 1 ; Length ( ~row ) ) ; ~key ) and IsEmpty ( FilterValues ( $keep ; ~id ) ) ; ~id ; "" )\n'
    '  ] ; ~out )\n'
    ')'
)

DROP_ROWS = (
    'While ( [ ~i = 0 ; ~n = ValueCount ( $existing ) ; ~out = "" ] ; ~i < ~n ; [\n'
    '  ~i = ~i + 1 ;\n'
    '  ~row = GetValue ( $existing ; ~i ) ;\n'
    '  ~id = Left ( ~row ; Position ( ~row ; Char ( 9 ) ; 1 ; 1 ) - 1 ) ;\n'
    '  ~out = If ( IsEmpty ( ~id ) or not IsEmpty ( FilterValues ( $keep ; ~id ) ) ; ~out ; List ( ~out ; ~id ) )\n'
    '] ; ~out )'
)

def set_if_changed(name, var):
    return [if_(f"not Exact ( ClientUser::{name} ; {var} )"), setfield("ClientUser", name, var), endif()]

AUTH_VARS = [
    ("$methodId", "CPRCUID"), ("$sCNameFirst", "CSTFNAME"), ("$duration", "NLENQNT"),
    ("$methodAbbr", "CSTFROLUID"), ("$sCId", "CSTFUID"),
    ("$dateStart", "DAUTEFFDT"), ("$dateEnd", "DAUTEXPDT"), ("$frequency", "CFRQINFO"),
]

write_steps_loops("16-Steps-rClientSyncing-upsert-ClientUser.fmxmlsnippet.xml", [
    comment("10/26/26: Update this child's ClientUser rows in place instead of deleting and recreating them. Deleting a row that an offline iPad had edited let MirrorSync bring it back as a duplicate auth."),
    comment("An rClient auth matches an existing row on staffId + service + start date. Only changed fields are written."),
    setvar("$existing", EXISTING_ROWS),
    setvar("$keep", '""'),
    setvar("$i", "0"),
    loop(),
    setvar("$clientUser", 'JSONGetElement_Valid ( $cstajson ; "[" & $i & "]" )'),
    exitloopif("IsEmpty ( $clientUser )"),
    *[setvar(v, f'JSONGetElement_Valid ( $clientUser ; "{k}" )') for v, k in AUTH_VARS],
    setvar("$sCIdFM", 'ExecuteSQL ( " select \\"__ID\\" from \\"UserAccount\\" where \\"staffId\\" = ? " ; "" ; "" ; $sCId )'),
    setvar("$methodFM", 'GetValue ( ExecuteSQL ( " select \\"listed\\" from \\"SessionType\\" where \\"export\\" = ? " ; "" ; "" ; $methodId ) ; 1 )'),
    setvar("$cuId", MATCH_ROW),
    if_("not IsEmpty ( $cuId )"),
    perform_find("ClientUser", "__ID", "==$cuId"),
    if_("Get ( FoundCount ) <> 1"),
    setvar("$cuId", '""'),
    endif(),
    endif(),
    if_("IsEmpty ( $cuId )"),
    newrecord(),
    setfield("ClientUser", "client_Id", "$clientIdFM"),
    setfield("ClientUser", "userId", "$sCId"),
    setfield("ClientUser", "methodId", "$methodId"),
    setfield("ClientUser", "dateStart", "$dateStart"),
    endif(),
    *set_if_changed("userFirstName", "$sCNameFirst"),
    *set_if_changed("duration", "$duration"),
    *set_if_changed("methodAbbr", "$methodAbbr"),
    *set_if_changed("method", "$methodFM"),
    *set_if_changed("user_Id", "$sCIdFM"),
    *set_if_changed("dateEnd", "$dateEnd"),
    *set_if_changed("frequency", "$frequency"),
    commit(),
    setvar("$keep", "List ( $keep ; ClientUser::__ID )"),
    setvar("$i", "$i + 1"),
    endloop(),
    comment("Delete rows rClient no longer lists, and any extra copy of an auth that was already matched."),
    setvar("$drop", DROP_ROWS),
    setvar("$j", "0"),
    loop(),
    setvar("$j", "$j + 1"),
    exitloopif("$j > ValueCount ( $drop )"),
    setvar("$dropId", "GetValue ( $drop ; $j )"),
    perform_find("ClientUser", "__ID", "==$dropId"),
    if_("Get ( FoundCount ) = 1"),
    deleterecord(),
    endif(),
    endloop(),
    comment("END update ClientUser in place"),
])

# 17-18 - Manage: Client "save" (10/26/26). The script rebuilds each ClientUser row
# from whatever keys the page sends. Rows loaded from FileMaker carry client_Id
# (ClientUser::asJSON includes it), but a row made with Add Provider doesn't, so it
# was saved orphaned: the provider vanished on reload and the child never reached
# that interventionist. Save also never touched Client::xuserIds, so even a linked
# row stayed invisible until Update Records For Security next ran.
CU = {"client_Id": 21, "user_Id": 16, "userFirstName": 12, "userLastName": 13, "userId": 11}

def setfield_cu(name, calc):
    return step(76, "Set Field",
                f'<Calculation>{cdata(calc)}</Calculation><Field table="ClientUser" id="{CU[name]}" name="{name}"/>')

STAFF = ('If ( IsEmpty ( ClientUser::userId ) ; "" ; Let ( ~r = GetValue ( ExecuteSQL ( '
         '"SELECT \\"__ID\\", \\"firstName\\", \\"lastName\\" FROM \\"UserAccount\\" WHERE \\"staffId\\" = ?" ; '
         'Char ( 9 ) ; ¶ ; ClientUser::userId ) ; 1 ) ; If ( Left ( ~r ; 1 ) = "?" ; "" ; Substitute ( ~r ; Char ( 9 ) ; ¶ ) ) ) )')

write_steps("17-Steps-ManageClient-save-link-provider.fmxmlsnippet.xml", [
    comment("10/26/26: Link every provider row to this child. A row added with Add Provider has no client_Id, so it was saved orphaned and disappeared on reload. Also fill user_Id and the name from UserAccount by staff ID."),
    setfield_cu("client_Id", "$data"),
    setvar("$staff", STAFF),
    if_("not IsEmpty ( $staff )"),
    setfield_cu("user_Id", "GetValue ( $staff ; 1 )"),
    setfield_cu("userFirstName", "GetValue ( $staff ; 2 )"),
    setfield_cu("userLastName", "GetValue ( $staff ; 3 )"),
    endif(),
    comment("END link provider row"),
])

def gotolayout_id(lid, name):
    return step(6, "Go to Layout",
                f'<LayoutDestination value="SelectedLayout"/><Layout id="{lid}" name="{escape(name)}"/>')

write_steps("18-Steps-ManageClient-save-rebuild-xuserIds.fmxmlsnippet.xml", [
    comment("10/26/26: Rebuild who can see this child straight away, with the same rule as Update Records For Security, so a newly added interventionist sees the child without waiting for that script."),
    commit(),
    gotolayout_id(9, "Client - Processing"),
    if_("Client::__ID = $data"),
    setfield("Client", "xuserIds", XUSERIDS_CALC),
    commit(),
    endif(),
    comment("END rebuild xuserIds"),
])

for name, n in written:
    print(f"{name}: {n}")
