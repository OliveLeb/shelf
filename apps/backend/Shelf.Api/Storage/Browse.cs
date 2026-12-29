using Shelf.Api.Authentication;

namespace Shelf.Api.Storage;

public sealed partial class StorageTransaction
{
    public async Task<BrowseResult> Browse(Account account, string space, Guid? folderId, string? sort, string? order)
    {
        if (space is not ("personal" or "common")) throw new StorageError(400, "invalid_space");
        await LockSpaces(account, folderId: folderId, rootSpace: space);
        ElementContext context;
        if (folderId is Guid id)
        {
            var access = await Access(account, id, "folder_not_found");
            // Personal browse is the account's own space, never a received shared folder.
            if (access.Kind != "folder" || (space == "personal" ? access.Owner != account.Id : access.Owner is not null))
                throw new StorageError(404, "folder_not_found");
            context = await ComposeContext(account, id, access);
        }
        else
            context = new(new(space), null, [], new(CanDownload: false, CanAdd: true, CanRename: false,
                CanMove: false, CanTrash: false, CanShare: false, CanCopy: false));

        var elements = await Content(account, folderId, sort, order, space);
        // These lists are exclusively owned or common: no per-entry access/subtree queries.
        var entries = elements.Select(element => new ElementEntry(element,
            Capabilities(element.Kind, canWrite: true, canManage: true, mutableSubtree: true, owner: space == "personal"))).ToList();
        return new(context, entries);
    }

    public async Task<ElementContext> Context(Account account, Guid id)
    {
        // SHARE conflicts with move/trash/share-revocation locks through response composition.
        await LockSpaces(account, elementId: id);
        var access = await Access(account, id);
        return await ComposeContext(account, id, access);
    }

    private async Task<ElementContext> ComposeContext(Account account, Guid id, ElementAccess access)
    {
        // Authorization precedes metadata reads. Filter inside SQL so hidden ancestor names
        // never enter the response, including when a directly shared root has a hidden parent.
        var ancestors = await Query(VisiblePath + """
            SELECT id, name FROM visible_path WHERE depth>0 ORDER BY depth DESC
            """, r => new ElementAncestor(r.GetGuid(0), r.GetString(1)), id, account.Id);
        var element = await Get(id);
        if (element.ParentId is Guid parent && !ancestors.Any(a => a.Id == parent))
            element = element with { ParentId = null };
        var kind = access.Owner is null ? "common" : access.Owner == account.Id ? "personal" : "shared";
        return new(new(kind), element, ancestors,
            Capabilities(access.Kind, access.CanWrite, access.CanManage,
                mutableSubtree: await MutableSubtree(account, id, access), owner: access.Owner == account.Id));
    }

    private static ElementCapabilities Capabilities(string kind, bool canWrite, bool canManage, bool mutableSubtree, bool owner) =>
        new(CanDownload: kind == "file", CanAdd: kind == "folder" && canWrite, CanRename: canWrite && canManage,
            CanMove: mutableSubtree, CanTrash: mutableSubtree, CanShare: owner, CanCopy: true);
}
